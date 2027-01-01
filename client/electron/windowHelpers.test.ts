import { BrowserWindow, shell } from "electron";
import { EventEmitter } from "node:events";
import {
  createAppWindowWebPreferences,
  createDisplayWindow,
  getBackgroundThrottlingForRole,
  isLikelyAuthPopupCompletionUrl,
  setupSharedSessionWindowOpenHandler,
  shouldUseSharedSessionChildWindow,
  focusWindow,
  applyAlwaysOnTopPolicy,
  getAlwaysOnTopLevel,
  getDefaultAlwaysOnTopForSurface,
  resolveAlwaysOnTopForSurface,
  setupAlwaysOnTopPolicy,
  getFailedWindowRecoveryAction,
  createDisplayWindowPlacementTracker,
  createWindowPlacementRequestGuard,
  placeWindowOnDisplay,
  waitForFullScreenState,
  setupReadyToShow,
  setupDisplayWindowFailureListeners,
  FULLSCREEN_TRANSITION_TIMEOUT_MS,
  DISPLAY_WINDOW_STARTUP_TIMEOUT_MS,
} from "./windowHelpers";
import {
  beginDisplayWindowLoad,
  clearDisplayWindows,
  getDisplayWindowLoadAttemptId,
  getDisplayWindowStatus,
  markDisplayWindowFailed,
  markDisplayWindowMainFrameLoaded,
  markDisplayWindowNavigationStarted,
  markDisplayWindowReady,
  setDisplayWindow,
  waitForDisplayWindowReadiness,
} from "./displayWindowStore";

type NativeTestWindow = EventEmitter & {
  webContents: EventEmitter & { isDestroyed: () => boolean };
  isDestroyed: () => boolean;
  isFullScreen: () => boolean;
  setFullScreen: (value: boolean) => void;
  setBounds: (bounds: { x: number; y: number; width: number; height: number }) => void;
  getBounds: () => { x: number; y: number; width: number; height: number };
  setAlwaysOnTop: jest.Mock;
  show: jest.Mock;
  focus: jest.Mock;
  moveTop: jest.Mock;
  destroy: () => void;
};

const makeNativeWindow = (options: {
  initialDisplayId?: number;
  initialFullScreen?: boolean;
  onSetBounds?: () => void;
} = {}): NativeTestWindow => {
  const window = new EventEmitter() as NativeTestWindow;
  let destroyed = false;
  const webContents = new EventEmitter() as NativeTestWindow["webContents"];
  webContents.isDestroyed = () => destroyed;
  window.webContents = webContents;
  let fullScreen = options.initialFullScreen ?? true;
  let bounds = {
    x: options.initialDisplayId === 3 ? 3840 : options.initialDisplayId === 2 ? 1920 : 0,
    y: 0,
    width: 1920,
    height: 1080,
  };
  window.isDestroyed = () => destroyed;
  window.isFullScreen = () => fullScreen;
  window.setFullScreen = (next) => {
    setTimeout(() => {
      if (destroyed) return;
      fullScreen = next;
      window.emit(next ? "enter-full-screen" : "leave-full-screen");
    }, 5);
  };
  window.setBounds = (next) => {
    bounds = next;
    options.onSetBounds?.();
  };
  window.getBounds = () => bounds;
  window.setAlwaysOnTop = jest.fn();
  window.show = jest.fn();
  window.focus = jest.fn();
  window.moveTop = jest.fn();
  window.destroy = () => {
    if (destroyed) return;
    destroyed = true;
    window.emit("closed");
  };
  return window;
};

const nativeDisplays = [
  { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
  { id: 2, bounds: { x: 1920, y: 0, width: 1920, height: 1080 } },
  { id: 3, bounds: { x: 3840, y: 0, width: 1280, height: 720 } },
];

jest.mock("electron", () => ({
  BrowserWindow: Object.assign(
    jest.fn().mockImplementation(() => ({
      loadURL: jest.fn(),
      loadFile: jest.fn(),
      isDestroyed: () => false,
      webContents: {
        on: jest.fn(),
        insertCSS: jest.fn(),
      },
    })),
    {
      fromWebContents: jest.fn(() => null),
    },
  ),
  shell: {
    openExternal: jest.fn(),
  },
}));

describe("display always-on-top policy", () => {
  it.each([
    ["projector", true],
    ["monitor", true],
    ["board", true],
    ["stream", false],
    [undefined, false],
  ])("uses the role default for surface %s", (surface, enabled) => {
    expect(getDefaultAlwaysOnTopForSurface(surface)).toBe(enabled);
  });

  it("lets a local preference override each surface default", () => {
    expect(resolveAlwaysOnTopForSurface("projector", false)).toBe(false);
    expect(resolveAlwaysOnTopForSurface("stream", true)).toBe(true);
    expect(resolveAlwaysOnTopForSurface("monitor", undefined)).toBe(true);
  });

  it("uses the first Windows level above the taskbar and floating elsewhere", () => {
    expect(getAlwaysOnTopLevel("win32")).toBe("pop-up-menu");
    expect(getAlwaysOnTopLevel("darwin")).toBe("floating");
    expect(getAlwaysOnTopLevel("linux")).toBe("floating");
  });

  it("keeps a protected display above the taskbar after readiness and restores policy across fullscreen changes", async () => {
    jest.useFakeTimers();
    try {
      const window = makeNativeWindow({ initialFullScreen: false });
      const applyPolicy = () => applyAlwaysOnTopPolicy(window as any, true);
      const cleanupPolicy = setupAlwaysOnTopPolicy(
        window as any,
        () => true,
      );
      const cleanupReady = setupReadyToShow(
        window as any,
        "projector",
        { saveWindowState: jest.fn() },
        { applyAlwaysOnTopPolicy: applyPolicy },
      );

      window.emit("ready-to-show");
      window.webContents.emit("did-finish-load");
      await jest.advanceTimersByTimeAsync(5);

      expect(window.isFullScreen()).toBe(true);
      expect(window.setAlwaysOnTop).toHaveBeenCalledWith(
        true,
        getAlwaysOnTopLevel(),
      );
      expect(window.setAlwaysOnTop).toHaveBeenLastCalledWith(
        true,
        getAlwaysOnTopLevel(),
      );

      window.setFullScreen(false);
      await jest.advanceTimersByTimeAsync(5);
      expect(window.setAlwaysOnTop).toHaveBeenLastCalledWith(false);

      window.setFullScreen(true);
      await jest.advanceTimersByTimeAsync(5);
      expect(window.setAlwaysOnTop).toHaveBeenLastCalledWith(
        true,
        getAlwaysOnTopLevel(),
      );
      cleanupReady();
      cleanupPolicy();
    } finally {
      jest.useRealTimers();
    }
  });

  it("does not let an old focus request raise a replaced window", async () => {
    jest.useFakeTimers();
    try {
      const window = makeNativeWindow({ initialFullScreen: false });
      let isCurrent = true;
      const focus = focusWindow(
        window as any,
        () => true,
        () => isCurrent,
      );
      isCurrent = false;
      await jest.advanceTimersByTimeAsync(5);

      await expect(focus).resolves.toBe(false);
      expect(window.setAlwaysOnTop).not.toHaveBeenCalledWith(
        true,
        getAlwaysOnTopLevel(),
      );
      expect(window.focus).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe("createDisplayWindow", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([
    ["projector", "/projector-full?output=projector"],
    ["monitor", "/monitor?output=monitor"],
    ["discussion board", "/boards/display"],
    ["custom opaque output", "/projector-full?output=lobby"],
  ])("uses a black native background for the %s", (_surface, route) => {
    const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
    const window = createDisplayWindow({
      bounds,
      route,
      isDev: true,
      dirname: "C:/app/dist-electron/main",
    });

    const options = (BrowserWindow as jest.Mock).mock.calls[0][0];
    expect(options).toEqual(
      expect.objectContaining({
        ...bounds,
        backgroundColor: "#000000",
        autoHideMenuBar: true,
        frame: false,
        show: false,
        webPreferences: expect.objectContaining({
          autoplayPolicy: "no-user-gesture-required",
          backgroundThrottling: false,
        }),
      }),
    );
    expect(options).not.toHaveProperty("transparent");
    expect(window.loadURL).toHaveBeenCalledWith(
      `https://local.worshipsync.net:3000#${route}`,
    );
  });

  it("keeps the Stream native background transparent with the existing window options", () => {
    const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
    const window = createDisplayWindow({
      bounds,
      route: "/stream?output=stream-main",
      isDev: true,
      dirname: "C:/app/dist-electron/main",
    });

    const options = (BrowserWindow as jest.Mock).mock.calls[0][0];
    expect(options).toEqual(
      expect.objectContaining({
        ...bounds,
        transparent: true,
        backgroundColor: "#00000000",
        autoHideMenuBar: true,
        frame: false,
        show: false,
        webPreferences: expect.objectContaining({
          autoplayPolicy: "no-user-gesture-required",
          backgroundThrottling: false,
        }),
      }),
    );
    expect(window.loadURL).toHaveBeenCalledWith(
      "https://local.worshipsync.net:3000#/stream?output=stream-main",
    );
  });

  it("keeps media playing with sound when the display is unfocused", () => {
    createDisplayWindow({
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      route: "/projector-full",
      isDev: true,
      dirname: "C:/app/dist-electron/main",
    });

    expect(BrowserWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        webPreferences: expect.objectContaining({
          autoplayPolicy: "no-user-gesture-required",
          backgroundThrottling: false,
        }),
      }),
    );
  });

  it("hides the cursor only when hideCursor is requested", () => {
    const window = createDisplayWindow({
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      route: "/projector-full",
      isDev: true,
      dirname: "C:/app/dist-electron/main",
      hideCursor: true,
    });

    const domReadyHandler = (window.webContents.on as jest.Mock).mock.calls.find(
      ([event]) => event === "dom-ready",
    )?.[1];
    expect(domReadyHandler).toEqual(expect.any(Function));
    domReadyHandler();
    expect(window.webContents.insertCSS).toHaveBeenCalledWith(
      "*, *::before, *::after { cursor: none !important; }",
    );
  });

  it("keeps the cursor visible by default so display sign-in stays usable", () => {
    const window = createDisplayWindow({
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
      route: "/projector-full",
      isDev: true,
      dirname: "C:/app/dist-electron/main",
    });

    const domReadyHandler = (window.webContents.on as jest.Mock).mock.calls.find(
      ([event]) => event === "dom-ready",
    )?.[1];
    expect(domReadyHandler).toBeUndefined();
  });
});

describe("createAppWindowWebPreferences", () => {
  it("shares the capture host's device identity partition with local consumers", () => {
    const host = createAppWindowWebPreferences("C:/app", "capture-host");
    const controller = createAppWindowWebPreferences("C:/app", "controller");
    const output = createAppWindowWebPreferences("C:/app", "audience-output");
    expect(host.partition).toBe("persist:worshipsync");
    expect([controller.partition, output.partition]).toEqual([host.partition, host.partition]);
    expect([host.backgroundThrottling, output.backgroundThrottling]).toEqual([false, false]);
  });
  it("enables native spellcheck only in the interactive controller window", () => {
    expect(createAppWindowWebPreferences("C:/app", "controller").spellcheck).toBe(true);
    expect(createAppWindowWebPreferences("C:/app", "audience-output").spellcheck).toBe(false);
    expect(createAppWindowWebPreferences("C:/app", "capture-host").spellcheck).toBe(false);
  });
  it("keeps controller and ordinary child windows eligible for background throttling", () => {
    expect(
      createAppWindowWebPreferences("C:/app/dist-electron/main", "controller")
        .backgroundThrottling,
    ).toBe(true);
    expect(
      createAppWindowWebPreferences(
        "C:/app/dist-electron/main",
        "same-app-child",
      ).backgroundThrottling,
    ).toBe(true);
    expect(
      createAppWindowWebPreferences(
        "C:/app/dist-electron/main",
        "incidental-popup",
      ).backgroundThrottling,
    ).toBe(true);
    expect(getBackgroundThrottlingForRole("incidental-popup")).toBe(true);
  });

  it("keeps audience output and active capture host windows unthrottled", () => {
    expect(
      createAppWindowWebPreferences(
        "C:/app/dist-electron/main",
        "audience-output",
      ).backgroundThrottling,
    ).toBe(false);
    expect(
      createAppWindowWebPreferences(
        "C:/app/dist-electron/main",
        "capture-host",
      ).backgroundThrottling,
    ).toBe(false);
  });
});

describe("shouldUseSharedSessionChildWindow", () => {
  it("allows same-app file URLs to share the session partition", () => {
    expect(
      shouldUseSharedSessionChildWindow(
        "file:///C:/app/index.html#/home",
        "file:///C:/app/index.html#/monitor",
      ),
    ).toBe(true);
  });

  it("blocks external URLs from inheriting the app session", () => {
    expect(
      shouldUseSharedSessionChildWindow(
        "file:///C:/app/index.html#/home",
        "https://github.com/K-Cheddar/worship-sync/releases/latest",
      ),
    ).toBe(false);
  });
});

describe("isLikelyAuthPopupCompletionUrl", () => {
  it("returns true for Firebase auth handler completion URL", () => {
    expect(
      isLikelyAuthPopupCompletionUrl(
        "file:///C:/app/index.html#/login",
        "https://worshipsync.firebaseapp.com/__/auth/handler?code=abc123&state=xyz",
      ),
    ).toBe(true);
  });

  it("returns true when popup navigates to about:blank", () => {
    expect(
      isLikelyAuthPopupCompletionUrl(
        "file:///C:/app/index.html#/login",
        "about:blank",
      ),
    ).toBe(true);
  });

  it("returns false for intermediate Microsoft login pages", () => {
    expect(
      isLikelyAuthPopupCompletionUrl(
        "file:///C:/app/index.html#/login",
        "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
      ),
    ).toBe(false);
  });
});

describe("setupSharedSessionWindowOpenHandler", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("keeps same-app child windows in the shared partition", () => {
    const setWindowOpenHandler = jest.fn();
    const webContents = {
      getURL: () => "file:///C:/app/index.html#/home",
      setWindowOpenHandler,
      on: jest.fn(),
    } as any;

    setupSharedSessionWindowOpenHandler(
      webContents,
      "C:/app/dist-electron/main",
    );

    const handler = setWindowOpenHandler.mock.calls[0][0];
    const result = handler({ url: "file:///C:/app/index.html#/monitor" });

    expect(result).toEqual(
      expect.objectContaining({
        action: "allow",
        overrideBrowserWindowOptions: expect.objectContaining({
          webPreferences: expect.objectContaining({
            partition: "persist:worshipsync",
            backgroundThrottling: true,
          }),
        }),
      }),
    );
    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it("opens external URLs outside the app and denies the popup", () => {
    const setWindowOpenHandler = jest.fn();
    const webContents = {
      getURL: () => "file:///C:/app/index.html#/home",
      setWindowOpenHandler,
      on: jest.fn(),
    } as any;

    setupSharedSessionWindowOpenHandler(
      webContents,
      "C:/app/dist-electron/main",
    );

    const handler = setWindowOpenHandler.mock.calls[0][0];
    const result = handler({
      url: "https://github.com/K-Cheddar/worship-sync/releases/latest",
    });

    expect(result).toEqual({ action: "deny" });
    expect(shell.openExternal).toHaveBeenCalledWith(
      "https://github.com/K-Cheddar/worship-sync/releases/latest",
    );
  });

  it("denies Firebase auth popups inside Electron", () => {
    const setWindowOpenHandler = jest.fn();
    const webContents = {
      getURL: () => "file:///C:/app/index.html#/home",
      setWindowOpenHandler,
      on: jest.fn(),
    } as any;

    setupSharedSessionWindowOpenHandler(
      webContents,
      "C:/app/dist-electron/main",
    );

    const handler = setWindowOpenHandler.mock.calls[0][0];
    const result = handler({
      url: "https://worshipsync.firebaseapp.com/__/auth/handler",
    });

    expect(result).toEqual({ action: "deny" });
    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it("denies custom auth domain popups inside Electron", () => {
    const setWindowOpenHandler = jest.fn();
    const webContents = {
      getURL: () => "file:///C:/app/index.html#/home",
      setWindowOpenHandler,
      on: jest.fn(),
    } as any;

    setupSharedSessionWindowOpenHandler(
      webContents,
      "C:/app/dist-electron/main",
    );

    const handler = setWindowOpenHandler.mock.calls[0][0];
    const result = handler({
      url: "https://auth.worshipsync.net/__/auth/handler",
    });

    expect(result).toEqual({ action: "deny" });
    expect(shell.openExternal).not.toHaveBeenCalled();
  });
});

describe("native display placement", () => {
  it("reloads a failed window in place on the requested display and moves it when the request targets another display", () => {
    expect(getFailedWindowRecoveryAction(1, 1, true)).toBe("reload");
    expect(getFailedWindowRecoveryAction(2, 1, true)).toBe("move");
    expect(getFailedWindowRecoveryAction(2, 1, false)).toBe("unavailable");
  });

  it("moves the existing failed native window to a different requested display without replacing its identity", async () => {
    const failedWindow = makeNativeWindow({ initialDisplayId: 1 });
    const savePreference = jest.fn();
    const action = getFailedWindowRecoveryAction(2, 1, true);
    expect(action).toBe("move");
    await expect(placeWindowOnDisplay(
      failedWindow as any,
      2,
      (id) => nativeDisplays.find((display) => display.id === id) as any,
      () => failedWindow.getBounds().x === 1920 ? 2 : 1,
      () => !failedWindow.isDestroyed(),
      savePreference,
    )).resolves.toBe("placed");

    expect(failedWindow.isDestroyed()).toBe(false);
    expect(failedWindow.getBounds().x).toBe(1920);
    expect(savePreference).toHaveBeenCalledWith(2);
  });

  it("recovers a failed startup on display A after moving and reloading the same window on display B", async () => {
    clearDisplayWindows();
    const window = makeNativeWindow({ initialDisplayId: 1 });
    let isLoadingMainFrame = true;
    (window.webContents as any).isLoadingMainFrame = () => isLoadingMainFrame;
    const getDisplayById = (displayId: number) =>
      nativeDisplays.find((display) => display.id === displayId) as any;
    const getActualDisplayId = (candidate: NativeTestWindow) =>
      candidate.getBounds().x === 1920 ? 2 : 1;
    const placementTracker = createDisplayWindowPlacementTracker(
      getDisplayById,
      getActualDisplayId as any,
    );
    const validatePlacement = placementTracker.register(window as any, 1);
    const onFailure = jest.fn((message: string) => {
      const attemptId = getDisplayWindowLoadAttemptId("projector", window) ?? 0;
      markDisplayWindowFailed("projector", window, message, attemptId);
    });
    setDisplayWindow("projector", window);
    const cleanupReady = setupReadyToShow(
      window as any,
      "projector",
      { saveWindowState: jest.fn() },
      {
        isCurrentWindow: () => true,
        validatePlacement,
        applyAlwaysOnTopPolicy: () =>
          applyAlwaysOnTopPolicy(window as any, true),
        onMainFrameLoadStarted: () =>
          markDisplayWindowNavigationStarted("projector", window),
        onMainFrameLoaded: (attemptId) =>
          markDisplayWindowMainFrameLoaded("projector", window, attemptId),
        onReady: (attemptId) =>
          markDisplayWindowReady("projector", window, attemptId),
        onFailure,
      },
    );
    const cleanupFailure = setupDisplayWindowFailureListeners(
      window as any,
      (message) => onFailure(message),
    );

    try {
      const initialReadiness = waitForDisplayWindowReadiness("projector", window);
      window.webContents.emit(
        "did-start-navigation",
        {},
        "file:///renderer/index.html#/projector-full",
        false,
        true,
      );
      window.emit("ready-to-show");
      isLoadingMainFrame = false;
      window.webContents.emit(
        "did-fail-load",
        {},
        -2,
        "initial renderer failure",
        "file:///renderer/index.html#/projector-full",
        true,
      );

      await expect(initialReadiness).resolves.toBe("failed");
      expect(getDisplayWindowStatus("projector")).toMatchObject({ status: "failed" });
      expect(getActualDisplayId(window)).toBe(1);

      expect(getFailedWindowRecoveryAction(2, getActualDisplayId(window), true)).toBe("move");
      await expect(placeWindowOnDisplay(
        window as any,
        2,
        getDisplayById,
        getActualDisplayId as any,
        () => true,
        jest.fn(),
      )).resolves.toBe("placed");
      placementTracker.recordPlacedDisplay(window as any, 2);

      const recoveryAttempt = beginDisplayWindowLoad("projector", window);
      expect(recoveryAttempt).toBe(2);
      const recoveredReadiness = waitForDisplayWindowReadiness("projector", window);
      isLoadingMainFrame = true;
      window.webContents.emit(
        "did-start-navigation",
        {},
        "file:///renderer/index.html#/projector-full",
        false,
        true,
      );
      isLoadingMainFrame = false;
      window.webContents.emit("did-finish-load");

      await expect(recoveredReadiness).resolves.toBe("ready");
      expect(getDisplayWindowStatus("projector")).toMatchObject({
        status: "ready",
        mainFrameLoaded: true,
      });
      expect(window.isDestroyed()).toBe(false);
      expect(window.isFullScreen()).toBe(true);
      expect(getActualDisplayId(window)).toBe(2);
      expect(window.getBounds().x).toBe(1920);
      expect(window.show).toHaveBeenCalledTimes(1);
      expect(window.setAlwaysOnTop).toHaveBeenLastCalledWith(
        true,
        getAlwaysOnTopLevel(),
      );
    } finally {
      cleanupFailure();
      cleanupReady();
      clearDisplayWindows();
    }
  });

  it("lets only the latest overlapping open placement request continue", () => {
    const requests = createWindowPlacementRequestGuard();
    const first = requests.begin("projector");
    const second = requests.begin("projector");

    expect(requests.isCurrent("projector", first)).toBe(false);
    expect(requests.isCurrent("projector", second)).toBe(true);
    expect(requests.isCurrent("monitor", second)).toBe(false);
  });

  it("waits for macOS-style fullscreen events before changing bounds and confirms placement", async () => {
    const window = makeNativeWindow({ initialDisplayId: 1 });
    const sequence: string[] = [];
    window.setFullScreen = (next) => {
      sequence.push(next ? "request-enter" : "request-exit");
      setTimeout(() => {
        sequence.push(next ? "entered" : "left");
        (window as any).isFullScreen = () => next;
        window.emit(next ? "enter-full-screen" : "leave-full-screen");
      }, 10);
    };
    window.setBounds = (bounds) => {
      sequence.push(`bounds:${bounds.x}`);
    };
    const savePreference = jest.fn();
    const move = placeWindowOnDisplay(
      window as any,
      2,
      (id) => nativeDisplays.find((display) => display.id === id) as any,
      () => (sequence.includes("bounds:1920") ? 2 : 1),
      () => true,
      savePreference,
    );

    expect(sequence).toEqual(["request-exit"]);
    await expect(move).resolves.toBe("placed");
    expect(sequence).toEqual([
      "request-exit",
      "left",
      "bounds:1920",
      "bounds:1920",
      "request-enter",
      "entered",
    ]);
    expect(savePreference).toHaveBeenCalledWith(2);
  });

  it("reapplies bounds when moving onto a differently scaled display", async () => {
    const window = makeNativeWindow({ initialDisplayId: 1 });
    const target = {
      id: 2,
      bounds: { x: 1920, y: -160, width: 2560, height: 1440 },
      scaleFactor: 1.5,
    };
    const appliedBounds: Array<ReturnType<typeof window.getBounds>> = [];
    window.setBounds = (bounds) => {
      appliedBounds.push(bounds);
    };
    const savePreference = jest.fn();

    await expect(
      placeWindowOnDisplay(
        window as any,
        target.id,
        (id) => id === target.id ? (target as any) : undefined,
        () => (appliedBounds.length ? target.id : 1),
        () => true,
        savePreference,
      ),
    ).resolves.toBe("placed");

    expect(appliedBounds).toEqual([target.bounds, target.bounds]);
    expect(savePreference).toHaveBeenCalledWith(target.id);
  });

  it("disables stacking while moving between monitors and restores it after reentering fullscreen", async () => {
    const window = makeNativeWindow({ initialDisplayId: 1 });
    const cleanupPolicy = setupAlwaysOnTopPolicy(window as any, () => true);
    const savePreference = jest.fn();

    await expect(
      placeWindowOnDisplay(
        window as any,
        2,
        (id) => nativeDisplays.find((display) => display.id === id) as any,
        () => (window.getBounds().x === 0 ? 1 : 2),
        () => true,
        savePreference,
      ),
    ).resolves.toBe("placed");

    expect(window.setAlwaysOnTop).toHaveBeenCalledWith(false);
    expect(window.setAlwaysOnTop).toHaveBeenLastCalledWith(
      true,
      getAlwaysOnTopLevel(),
    );
    expect(savePreference).toHaveBeenCalledWith(2);
    cleanupPolicy();
  });

  it("does not replace the saved physical preference when the target monitor disconnects", async () => {
    let targetAvailable = true;
    const window = makeNativeWindow({
      initialDisplayId: 1,
      onSetBounds: () => {
        targetAvailable = false;
      },
    });
    const savePreference = jest.fn();
    const move = placeWindowOnDisplay(
      window as any,
      2,
      (id) =>
        id === 2 && !targetAvailable
          ? undefined
          : (nativeDisplays.find((display) => display.id === id) as any),
      () => 1,
      () => true,
      savePreference,
    );

    await expect(move).resolves.toBe("display-unavailable");
    expect(window.isFullScreen()).toBe(true);
    expect(savePreference).not.toHaveBeenCalled();
  });

  it("ignores an interrupted fullscreen event until the requested state arrives", async () => {
    const window = makeNativeWindow({ initialDisplayId: 1 });
    let fullScreen = true;
    window.isFullScreen = () => fullScreen;
    window.setFullScreen = (next) => {
      fullScreen = next;
    };
    const bounds = jest.fn();
    window.setBounds = bounds;
    const savePreference = jest.fn();
    const move = placeWindowOnDisplay(
      window as any,
      2,
      (id) => nativeDisplays.find((display) => display.id === id) as any,
      () => (bounds.mock.calls.length > 0 ? 2 : 1),
      () => true,
      savePreference,
    );

    window.emit("enter-full-screen");
    expect(bounds).not.toHaveBeenCalled();
    fullScreen = false;
    window.emit("leave-full-screen");

    await expect(move).resolves.toBe("placed");
    expect(bounds).toHaveBeenCalledTimes(2);
    expect(savePreference).toHaveBeenCalledWith(2);
    expect(window.listenerCount("enter-full-screen")).toBe(0);
    expect(window.listenerCount("leave-full-screen")).toBe(0);
  });

  it("returns a bounded failure and removes listeners when Electron omits fullscreen events", async () => {
    jest.useFakeTimers();
    try {
      const window = makeNativeWindow();
      window.setFullScreen = jest.fn();
      const transition = waitForFullScreenState(window as any, false);

      expect(window.listenerCount("enter-full-screen")).toBe(1);
      expect(window.listenerCount("leave-full-screen")).toBe(1);
      expect(window.listenerCount("closed")).toBe(1);
      await jest.advanceTimersByTimeAsync(FULLSCREEN_TRANSITION_TIMEOUT_MS);

      await expect(transition).resolves.toBe(false);
      expect(window.listenerCount("enter-full-screen")).toBe(0);
      expect(window.listenerCount("leave-full-screen")).toBe(0);
      expect(window.listenerCount("closed")).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it("lets the latest of rapidly repeated placement requests own the final position", async () => {
    const window = makeNativeWindow({ initialDisplayId: 1 });
    const savePreference = jest.fn();
    const latestDisplay: Record<number, number> = { 1920: 2, 3840: 3 };
    const getActualDisplayId = (candidate: NativeTestWindow) =>
      latestDisplay[candidate.getBounds().x] ?? 1;
    const first = placeWindowOnDisplay(
      window as any,
      2,
      (id) => nativeDisplays.find((display) => display.id === id) as any,
      getActualDisplayId as any,
      () => true,
      savePreference,
    );
    const second = placeWindowOnDisplay(
      window as any,
      3,
      (id) => nativeDisplays.find((display) => display.id === id) as any,
      getActualDisplayId as any,
      () => true,
      savePreference,
    );

    await expect(first).resolves.toBe("superseded");
    await expect(second).resolves.toBe("placed");
    expect(window.getBounds().x).toBe(3840);
    expect(savePreference).toHaveBeenCalledTimes(1);
    expect(savePreference).toHaveBeenCalledWith(3);
    expect(window.listenerCount("enter-full-screen")).toBe(0);
    expect(window.listenerCount("leave-full-screen")).toBe(0);
  });

  it("stops waiting when a window closes during fullscreen exit", async () => {
    const window = makeNativeWindow({ initialDisplayId: 1 });
    const savePreference = jest.fn();
    const move = placeWindowOnDisplay(
      window as any,
      2,
      (id) => nativeDisplays.find((display) => display.id === id) as any,
      () => 1,
      () => !window.isDestroyed(),
      savePreference,
    );
    window.destroy();

    await expect(move).resolves.toBe("window-not-open");
    expect(savePreference).not.toHaveBeenCalled();
  });

  it("keeps a focused fullscreen display above other windows", async () => {
    const window = makeNativeWindow({ initialDisplayId: 1 });
    await expect(
      focusWindow(window as any, () => true),
    ).resolves.toBe(true);
    expect(window.isFullScreen()).toBe(true);
    expect(window.show).toHaveBeenCalledTimes(1);
    expect(window.focus).toHaveBeenCalledTimes(1);
    expect(window.setAlwaysOnTop).toHaveBeenLastCalledWith(
      true,
      getAlwaysOnTopLevel(),
    );
    expect(window.moveTop).toHaveBeenCalledTimes(1);
  });
});

describe("setupDisplayWindowFailureListeners", () => {
  it("ignores a late failure while a replacement main-frame navigation is loading", () => {
    const window = makeNativeWindow();
    let isLoadingMainFrame = true;
    window.webContents.isLoadingMainFrame = () => isLoadingMainFrame;
    const onFailure = jest.fn();
    const cleanup = setupDisplayWindowFailureListeners(window as any, onFailure);

    window.webContents.emit("did-fail-load", {}, -2, "old navigation failed", "old-url", true);
    expect(onFailure).not.toHaveBeenCalled();

    isLoadingMainFrame = false;
    window.webContents.emit("did-fail-load", {}, -2, "current navigation failed", "new-url", true);
    expect(onFailure).toHaveBeenCalledWith("The display could not load: current navigation failed");
    cleanup();
  });

  it("reports main-frame load failures and renderer crashes but ignores aborted navigations", () => {
    const window = makeNativeWindow();
    const onFailure = jest.fn();
    const cleanup = setupDisplayWindowFailureListeners(window as any, onFailure);

    window.webContents.emit("did-fail-load", {}, -3, "aborted", "url", true);
    window.webContents.emit("did-fail-load", {}, -2, "network error", "url", false);
    expect(onFailure).not.toHaveBeenCalled();

    window.webContents.emit("did-fail-load", {}, -2, "network error", "url", true);
    window.webContents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 9 });
    expect(onFailure).toHaveBeenCalledTimes(2);
    expect(onFailure).toHaveBeenNthCalledWith(1, "The display could not load: network error");
    expect(onFailure).toHaveBeenNthCalledWith(2, "The display stopped responding (crashed).");

    cleanup();
    window.webContents.emit("render-process-gone", {}, { reason: "killed", exitCode: 1 });
    expect(onFailure).toHaveBeenCalledTimes(2);
  });

  it("cleans up safely after native window and webContents destruction", () => {
    const window = makeNativeWindow();
    const cleanup = setupDisplayWindowFailureListeners(window as any, jest.fn());

    window.destroy();

    expect(cleanup).not.toThrow();
  });

  it("waits for both main-frame load and initial paint and does not protect a failed fullscreen window", async () => {
    jest.useFakeTimers();
    try {
      const window = makeNativeWindow();
      window.isFullScreen = () => false;
      window.setFullScreen = jest.fn();
      const onMainFrameLoaded = jest.fn();
      const onReady = jest.fn();
      const onFailure = jest.fn();
      const cleanup = setupReadyToShow(
        window as any,
        "projector",
        { saveWindowState: jest.fn() },
        { onMainFrameLoaded, onReady, onFailure },
      );

      window.emit("ready-to-show");
      expect(window.show).not.toHaveBeenCalled();
      expect(onReady).not.toHaveBeenCalled();
      window.webContents.emit("did-finish-load");
      expect(onMainFrameLoaded).toHaveBeenCalledTimes(1);
      expect(window.show).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(FULLSCREEN_TRANSITION_TIMEOUT_MS);

      expect(onReady).not.toHaveBeenCalled();
      expect(onFailure).toHaveBeenCalledWith(
        "The display could not enter fullscreen.",
        1,
      );
      expect(window.setAlwaysOnTop).not.toHaveBeenCalledWith(
        true,
        getAlwaysOnTopLevel(),
      );
      expect(window.setAlwaysOnTop).toHaveBeenCalledWith(false);
      cleanup();
      expect(window.listenerCount("ready-to-show")).toBe(0);
      expect(window.webContents.listenerCount("did-finish-load")).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it("marks each main-frame reload ready without replaying native-window setup", async () => {
    jest.useFakeTimers();
    try {
      const window = makeNativeWindow();
      const onMainFrameLoaded = jest.fn();
      const onReady = jest.fn();
      const onFailure = jest.fn();
      const cleanup = setupReadyToShow(
        window as any,
        "projector",
        { saveWindowState: jest.fn() },
        { onMainFrameLoaded, onReady, onFailure },
      );
      const navigate = () => window.webContents.emit(
        "did-start-navigation",
        {},
        "file:///renderer/index.html#/projector",
        false,
        true,
      );

      navigate();
      window.emit("ready-to-show");
      window.webContents.emit("did-finish-load");
      await jest.advanceTimersByTimeAsync(10);
      expect(onReady).toHaveBeenCalledTimes(1);
      expect(window.show).toHaveBeenCalledTimes(1);

      navigate();
      window.webContents.emit("did-finish-load");
      await jest.advanceTimersByTimeAsync(10);
      expect(onMainFrameLoaded).toHaveBeenCalledTimes(2);
      expect(onReady).toHaveBeenCalledTimes(2);
      expect(window.show).toHaveBeenCalledTimes(1);
      expect(window.focus).toHaveBeenCalledTimes(1);
      expect(onFailure).not.toHaveBeenCalled();
      cleanup();
    } finally {
      jest.useRealTimers();
    }
  });

  it("fails a stalled renderer reload within the load timeout and can be rearmed", async () => {
    jest.useFakeTimers();
    try {
      const window = makeNativeWindow();
      const onReady = jest.fn();
      const onFailure = jest.fn();
      const cleanup = setupReadyToShow(
        window as any,
        "projector",
        { saveWindowState: jest.fn() },
        { onReady, onFailure },
      );
      window.webContents.emit("did-start-navigation", {}, "file:///initial", false, true);
      window.emit("ready-to-show");
      window.webContents.emit("did-finish-load");
      await jest.advanceTimersByTimeAsync(10);
      expect(onReady).toHaveBeenCalledTimes(1);

      window.webContents.emit("did-start-navigation", {}, "file:///reload", false, true);
      await jest.advanceTimersByTimeAsync(DISPLAY_WINDOW_STARTUP_TIMEOUT_MS);
      expect(onFailure).toHaveBeenCalledWith("The display did not finish opening.", 2);

      window.webContents.emit("did-start-navigation", {}, "file:///retry", false, true);
      window.webContents.emit("did-finish-load");
      await jest.advanceTimersByTimeAsync(10);
      expect(onReady).toHaveBeenCalledTimes(2);
      cleanup();
    } finally {
      jest.useRealTimers();
    }
  });
});
