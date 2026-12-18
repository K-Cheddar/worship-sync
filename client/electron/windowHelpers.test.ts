import { BrowserWindow, shell } from "electron";
import {
  createAppWindowWebPreferences,
  createDisplayWindow,
  getBackgroundThrottlingForRole,
  isLikelyAuthPopupCompletionUrl,
  setupSharedSessionWindowOpenHandler,
  shouldUseSharedSessionChildWindow,
} from "./windowHelpers";

jest.mock("electron", () => ({
  BrowserWindow: Object.assign(
    jest.fn().mockImplementation(() => ({
      loadURL: jest.fn(),
      loadFile: jest.fn(),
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
