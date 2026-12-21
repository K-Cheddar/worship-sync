import { BrowserWindow, shell, type WebContents } from "electron";
import { join } from "node:path";
import type { WindowType } from "./windowState";

/** Shared origin/device identity for capture joins, auth, and same-app children. */
export const WORSHIPSYNC_SESSION_PARTITION = "persist:worshipsync";

export type BrowserWindowRole =
  | "controller"
  | "audience-output"
  | "capture-host"
  | "same-app-child"
  | "incidental-popup";

const BACKGROUND_THROTTLING_BY_ROLE: Record<BrowserWindowRole, boolean> = {
  controller: true,
  "audience-output": false,
  "capture-host": false,
  "same-app-child": true,
  "incidental-popup": true,
};

export const getBackgroundThrottlingForRole = (
  role: BrowserWindowRole,
): boolean => BACKGROUND_THROTTLING_BY_ROLE[role];

export const createAppWindowWebPreferences = (
  electronMainDirname: string,
  role: BrowserWindowRole,
): Electron.WebPreferences => ({
  preload: join(electronMainDirname, "../preload/preload.mjs"),
  partition: WORSHIPSYNC_SESSION_PARTITION,
  nodeIntegration: false,
  contextIsolation: true,
  sandbox: false,
  backgroundThrottling: getBackgroundThrottlingForRole(role),
});

const sharedChildWindowWebPreferences = (electronMainDirname: string) =>
  createAppWindowWebPreferences(electronMainDirname, "same-app-child");

const EXTERNAL_CHILD_WINDOW_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const OAUTH_POPUP_HOST_PATTERNS = [
  /\.firebaseapp\.com$/i,
  /^auth\.worshipsync\.net$/i,
  /\.google\.com$/i,
  /^login\.microsoftonline\.com$/i,
  /^login\.live\.com$/i,
  /^account\.live\.com$/i,
];

const isAuthPopupUrl = (targetUrl: string): boolean => {
  try {
    const target = new URL(targetUrl);
    if (target.protocol !== "https:") return false;
    return OAUTH_POPUP_HOST_PATTERNS.some((pattern) =>
      pattern.test(target.hostname),
    );
  } catch {
    return false;
  }
};

const AUTH_HANDLER_PATH = "/__/auth/handler";
const hasAuthCompletionSignals = (value: string): boolean => {
  const normalized = value.toLowerCase();
  return (
    normalized.includes("code=") ||
    normalized.includes("state=") ||
    normalized.includes("oauth") ||
    normalized.includes("error=") ||
    normalized.includes("firebaseerror=")
  );
};

export const isLikelyAuthPopupCompletionUrl = (
  parentUrl: string,
  targetUrl: string,
): boolean => {
  try {
    const target = new URL(targetUrl);
    if (
      target.protocol === "about:" &&
      target.pathname.toLowerCase() === "blank"
    ) {
      return true;
    }

    if (
      target.protocol === "https:" &&
      target.pathname.toLowerCase() === AUTH_HANDLER_PATH &&
      (hasAuthCompletionSignals(target.search) ||
        hasAuthCompletionSignals(target.hash))
    ) {
      return true;
    }

    const parent = new URL(parentUrl);
    if (parent.protocol === "file:" && target.protocol === "file:") {
      return target.pathname === parent.pathname;
    }

    if (
      (parent.protocol === "https:" || parent.protocol === "http:") &&
      (target.protocol === "https:" || target.protocol === "http:")
    ) {
      return target.origin === parent.origin;
    }
  } catch {
    return false;
  }
  return false;
};

/**
 * Only same-app child windows should inherit the WorshipSync session partition and preload.
 * External links should open in the OS browser instead of receiving app privileges.
 */
export const shouldUseSharedSessionChildWindow = (
  parentUrl: string,
  targetUrl: string,
): boolean => {
  try {
    const parent = new URL(parentUrl);
    const target = new URL(targetUrl);

    if (target.protocol === "file:") {
      return parent.protocol === "file:" && target.pathname === parent.pathname;
    }

    if (target.protocol === "http:" || target.protocol === "https:") {
      return target.origin === parent.origin;
    }

    return false;
  } catch {
    return false;
  }
};

/**
 * Child windows from window.open / middle-click do not inherit `partition` by default,
 * so they appear logged out. Force the same partition and preload as other app windows.
 */
export const setupSharedSessionWindowOpenHandler = (
  webContents: WebContents,
  electronMainDirname: string,
): void => {
  webContents.setWindowOpenHandler(({ url }) => {
    if (shouldUseSharedSessionChildWindow(webContents.getURL(), url)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          webPreferences: sharedChildWindowWebPreferences(electronMainDirname),
        },
      };
    }

    if (isAuthPopupUrl(url)) {
      // Desktop provider sign-in uses the explicit browser broker flow.
      // Renderer-created OAuth popups can trip Electron's sandbox bootstrap.
      return { action: "deny" };
    }

    try {
      const target = new URL(url);
      if (EXTERNAL_CHILD_WINDOW_PROTOCOLS.has(target.protocol)) {
        void shell.openExternal(url);
      }
    } catch {
      // Ignore malformed URLs and deny the popup.
    }

    return { action: "deny" };
  });
};

interface WindowConfig {
  bounds: { x: number; y: number; width: number; height: number };
  route: string;
  isDev: boolean;
  dirname: string;
  /** Hide the mouse pointer in this window when the display is output-only. */
  hideCursor?: boolean;
}

export type WindowPlacementResult =
  | "placed"
  | "display-unavailable"
  | "window-not-open"
  | "placement-failed"
  | "window-load-failed"
  | "shutting-down"
  | "superseded";

const placementGenerations = new WeakMap<BrowserWindow, number>();

export const waitForFullScreenState = (
  window: BrowserWindow,
  fullScreen: boolean,
): Promise<boolean> => {
  if (window.isDestroyed()) return Promise.resolve(false);
  if (window.isFullScreen() === fullScreen) return Promise.resolve(true);

  return new Promise((resolve) => {
    const stateEvent = fullScreen ? "enter-full-screen" : "leave-full-screen";
    let settled = false;
    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      window.removeListener(stateEvent, onStateChanged);
      window.removeListener("closed", onClosed);
      resolve(result);
    };
    const onStateChanged = () => finish(true);
    const onClosed = () => finish(false);
    window.on(stateEvent, onStateChanged);
    window.on("closed", onClosed);

    // A native event can be delivered after Electron has already changed its
    // reported state, between the initial check and the listener install.
    if (window.isFullScreen() === fullScreen) {
      finish(true);
      return;
    }

    if (window.isDestroyed()) {
      finish(false);
      return;
    }
    if (window.isFullScreen() === fullScreen) {
      finish(true);
      return;
    }
    try {
      window.setFullScreen(fullScreen);
    } catch {
      finish(false);
    }
  });
};

export const placeWindowOnDisplay = async (
  window: BrowserWindow | null,
  displayId: number,
  getDisplayById: (id: number) => Electron.Display | undefined,
  getActualDisplayId: (window: BrowserWindow) => number | undefined,
  isCurrentWindow: (window: BrowserWindow) => boolean,
  saveDisplayPreference: (displayId: number) => void,
): Promise<WindowPlacementResult> => {
  if (!getDisplayById(displayId)) return "display-unavailable";
  if (!window || window.isDestroyed() || !isCurrentWindow(window)) {
    return "window-not-open";
  }

  const generation = (placementGenerations.get(window) ?? 0) + 1;
  placementGenerations.set(window, generation);
  const isLatest = () =>
    !window.isDestroyed() &&
    isCurrentWindow(window) &&
    placementGenerations.get(window) === generation;
  const currentResult = (): WindowPlacementResult | null => {
    if (!isLatest()) {
      return placementGenerations.get(window) === generation
        ? "window-not-open"
        : "superseded";
    }
    return null;
  };

  if (
    window.isFullScreen() &&
    getActualDisplayId(window) === displayId
  ) {
    saveDisplayPreference(displayId);
    return "placed";
  }

  if (window.isFullScreen()) {
    const leftFullScreen = await waitForFullScreenState(window, false);
    const result = currentResult();
    if (result) return result;
    if (!leftFullScreen) return "placement-failed";
  }

  let targetDisplay = getDisplayById(displayId);
  if (!targetDisplay) {
    if (isLatest()) await waitForFullScreenState(window, true);
    return currentResult() ?? "display-unavailable";
  }
  const bounds = {
    x: targetDisplay.bounds.x,
    y: targetDisplay.bounds.y,
    width: targetDisplay.bounds.width,
    height: targetDisplay.bounds.height,
  };

  try {
    window.setBounds(bounds);
    // Retain the second placement pass used for mixed scale-factor displays.
    window.setBounds(bounds);
  } catch {
    if (isLatest() && !window.isDestroyed()) {
      await waitForFullScreenState(window, true);
    }
    return currentResult() ?? "placement-failed";
  }

  const resultAfterBounds = currentResult();
  if (resultAfterBounds) return resultAfterBounds;
  targetDisplay = getDisplayById(displayId);
  if (!targetDisplay) {
    await waitForFullScreenState(window, true);
    return currentResult() ?? "display-unavailable";
  }

  const enteredFullScreen = await waitForFullScreenState(window, true);
  const resultAfterFullScreen = currentResult();
  if (resultAfterFullScreen) return resultAfterFullScreen;
  if (!enteredFullScreen) return "placement-failed";
  if (!getDisplayById(displayId)) return "display-unavailable";
  if (getActualDisplayId(window) !== displayId) return "placement-failed";

  saveDisplayPreference(displayId);
  return "placed";
};

export const setupDisplayWindowFailureListeners = (
  window: BrowserWindow,
  onFailure: (message: string) => void,
): (() => void) => {
  const onFailedLoad = (
    _event: Electron.Event,
    errorCode: number,
    errorDescription: string,
    _validatedURL: string,
    isMainFrame: boolean,
  ) => {
    // Electron reports aborted navigations during renderer redirects as -3.
    if (isMainFrame && errorCode !== -3) {
      onFailure(`The display could not load: ${errorDescription}`);
    }
  };
  const onRenderProcessGone = (
    _event: Electron.Event,
    details: { reason: string; exitCode: number },
  ) => {
    onFailure(`The display stopped responding (${details.reason}).`);
  };
  window.webContents.on("did-fail-load", onFailedLoad);
  window.webContents.on("render-process-gone", onRenderProcessGone);
  return () => {
    window.webContents.removeListener("did-fail-load", onFailedLoad);
    window.webContents.removeListener("render-process-gone", onRenderProcessGone);
  };
};

export const setupWindowEventListeners = (
  window: BrowserWindow,
  windowType: WindowType,
  windowStateManager: any,
  onClosed: () => void,
) => {
  // Only track when window closes to update wasOpen state
  // Since windows are always fullscreen, we don't need to track moves/resizes
  window.on("closed", onClosed);
  return () => window.removeListener("closed", onClosed);
};

export const createDisplayWindow = (config: WindowConfig): BrowserWindow => {
  // The stream surface must stay transparent so OBS and browser captures can
  // composite behind it. Without this the native window paints an opaque
  // background under the transparent CSS, making the Electron stream window
  // unusable for capture even though the browser route is fine.
  const isTransparentSurface = config.route.startsWith("/stream");

  const window = new BrowserWindow({
    ...config.bounds,
    ...(isTransparentSurface
      ? { transparent: true, backgroundColor: "#00000000" }
      : { backgroundColor: "#000000" }),
    webPreferences: {
      ...createAppWindowWebPreferences(config.dirname, "audience-output"),
      // Dedicated outputs receive presentation changes without a local click.
      // Allow routed capture sound to start with the live video stream.
      autoplayPolicy: "no-user-gesture-required",
    },
    autoHideMenuBar: true,
    frame: false,
    show: false,
  });

  // Output-only displays can hide a stray pointer, while operator-facing
  // displays keep it available for local scrolling and interaction.
  if (config.hideCursor) {
    window.webContents.on("dom-ready", () => {
      void window.webContents.insertCSS(
        "*, *::before, *::after { cursor: none !important; }",
      );
    });
  }

  if (config.isDev) {
    // Ensure route starts with # for hash routing
    const hashRoute = config.route.startsWith("#")
      ? config.route
      : `#${config.route}`;
    void Promise.resolve(
      window.loadURL(`https://local.worshipsync.net:3000${hashRoute}`),
    ).catch(() => undefined);
  } else {
    void Promise.resolve(
      window.loadFile(join(config.dirname, "../renderer/index.html"), {
        hash: config.route,
      }),
    ).catch(() => undefined);
  }

  return window;
};

export const setupReadyToShow = (
  window: BrowserWindow,
  windowType: WindowType,
  windowStateManager: any,
  options: {
    isCurrentWindow?: () => boolean;
    saveWindowState?: boolean;
    validatePlacement?: () => boolean;
    onReady?: () => void;
    onFailure?: (message: string) => void;
  } = {},
): (() => void) => {
  let disposed = false;
  let topTimer: ReturnType<typeof setTimeout> | null = null;
  const isCurrent = () => !disposed && (options.isCurrentWindow?.() ?? true);
  const onReadyToShow = () => {
    void (async () => {
      if (window.isDestroyed() || !isCurrent()) return;
      try {
        if (options.validatePlacement && !options.validatePlacement()) {
          options.onFailure?.("The selected display is no longer available.");
          return;
        }
        window.setAlwaysOnTop(true);
        window.show();
        window.focus();
        window.moveTop();
        const enteredFullScreen = await waitForFullScreenState(window, true);
        if (!enteredFullScreen || window.isDestroyed() || !isCurrent()) {
          if (!window.isDestroyed() && isCurrent()) {
            options.onFailure?.("The display could not enter fullscreen.");
          }
          return;
        }
        if (options.validatePlacement && !options.validatePlacement()) {
          options.onFailure?.("The selected display is no longer available.");
          return;
        }
        if (options.saveWindowState !== false) {
          windowStateManager.saveWindowState(windowType, window);
        }
        options.onReady?.();
        topTimer = setTimeout(() => {
          topTimer = null;
          if (!window.isDestroyed() && isCurrent()) {
            window.setAlwaysOnTop(false);
          }
        }, 100);
      } catch (error) {
        options.onFailure?.(
          error instanceof Error ? error.message : "The display could not open.",
        );
      }
    })();
  };
  window.once("ready-to-show", onReadyToShow);

  return () => {
    disposed = true;
    window.removeListener("ready-to-show", onReadyToShow);
    if (topTimer !== null) {
      clearTimeout(topTimer);
      topTimer = null;
    }
  };
};

export const focusWindow = async (
  window: BrowserWindow | null,
): Promise<boolean> => {
  if (!window || window.isDestroyed()) return false;

  if (!window.isFullScreen() && !(await waitForFullScreenState(window, true))) {
    return false;
  }
  if (window.isDestroyed()) return false;
  window.setAlwaysOnTop(true);
  window.show();
  window.focus();
  window.moveTop();

  setTimeout(() => {
    if (!window.isDestroyed()) window.setAlwaysOnTop(false);
  }, 100);

  return true;
};
