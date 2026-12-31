import { BrowserWindow, shell, type WebContents } from "electron";
import { join } from "node:path";
import type { WindowType } from "./windowState";
import type { WindowPlacementResult } from "../src/types/electron";
export type { WindowPlacementResult } from "../src/types/electron";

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
  spellcheck: role === "controller",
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
  deferLoad?: boolean;
  /** Hide the mouse pointer in this window when the display is output-only. */
  hideCursor?: boolean;
}

export const FULLSCREEN_TRANSITION_TIMEOUT_MS = 5_000;
export const DISPLAY_WINDOW_STARTUP_TIMEOUT_MS = 30_000;

export type AlwaysOnTopLevel = "floating" | "pop-up-menu";

/**
 * Electron's `floating` level is below the Windows taskbar. `pop-up-menu` is
 * the first supported Windows level above it; other platforms keep the normal
 * floating level used for always-on-top windows.
 */
export const getAlwaysOnTopLevel = (
  platform: NodeJS.Platform = process.platform,
): AlwaysOnTopLevel => (platform === "win32" ? "pop-up-menu" : "floating");

/** Display roles come from the route/profile, never from the operator's label. */
export const getDefaultAlwaysOnTopForSurface = (
  surface?: string,
): boolean =>
  surface === "projector" ||
  surface === "monitor" ||
  surface === "board";

export const resolveAlwaysOnTopForSurface = (
  surface: string | undefined,
  preference?: boolean,
): boolean =>
  typeof preference === "boolean"
    ? preference
    : getDefaultAlwaysOnTopForSurface(surface);

const setAlwaysOnTopSafely = (window: BrowserWindow, value: boolean): void => {
  if (window.isDestroyed()) return;
  try {
    if (value) {
      window.setAlwaysOnTop(true, getAlwaysOnTopLevel());
    } else {
      window.setAlwaysOnTop(false);
    }
  } catch {
    // Native window teardown can race a pending fullscreen completion.
  }
};

/** Apply the configured preference only while this native window is fullscreen. */
export const applyAlwaysOnTopPolicy = (
  window: BrowserWindow,
  enabled: boolean,
): boolean => {
  const shouldBeOnTop =
    !window.isDestroyed() && enabled && window.isFullScreen();
  setAlwaysOnTopSafely(window, shouldBeOnTop);
  return shouldBeOnTop;
};

/** Keep fullscreen transitions aligned with the current local preference. */
export const setupAlwaysOnTopPolicy = (
  window: BrowserWindow,
  getEnabled: () => boolean,
): (() => void) => {
  if (window.isDestroyed()) return () => undefined;
  const onFullScreenChanged = () => {
    applyAlwaysOnTopPolicy(window, getEnabled());
  };
  window.on("enter-full-screen", onFullScreenChanged);
  window.on("leave-full-screen", onFullScreenChanged);
  onFullScreenChanged();
  return () => {
    try {
      if (!window.isDestroyed()) {
        window.removeListener("enter-full-screen", onFullScreenChanged);
        window.removeListener("leave-full-screen", onFullScreenChanged);
      }
    } catch {
      // Window teardown can race lifecycle cleanup.
    }
  };
};

type PlacementOperation = {
  generation: number;
  abortController: AbortController;
};

const placementOperations = new WeakMap<BrowserWindow, PlacementOperation>();

export const getFailedWindowRecoveryAction = (
  requestedDisplayId: number,
  currentDisplayId: number | undefined,
  requestedDisplayAvailable: boolean,
): "reload" | "move" | "unavailable" => {
  if (!requestedDisplayAvailable) return "unavailable";
  return currentDisplayId === requestedDisplayId ? "reload" : "move";
};

export const createDisplayWindowPlacementTracker = (
  getDisplayById: (displayId: number) => Electron.Display | undefined,
  getActualDisplayId: (window: BrowserWindow) => number | undefined,
) => {
  const validators = new WeakMap<
    BrowserWindow,
    { validate: (window: BrowserWindow) => boolean; setExpectedDisplayId: (displayId: number) => void }
  >();
  return {
    register(window: BrowserWindow, initialDisplayId: number): () => boolean {
      let expectedDisplayId = initialDisplayId;
      const validator = {
        validate: (candidate: BrowserWindow) => Boolean(
          getDisplayById(expectedDisplayId) &&
            getActualDisplayId(candidate) === expectedDisplayId,
        ),
        setExpectedDisplayId: (displayId: number) => {
          expectedDisplayId = displayId;
        },
      };
      validators.set(window, validator);
      return () => validator.validate(window);
    },
    recordPlacedDisplay(window: BrowserWindow, displayId: number): void {
      validators.get(window)?.setExpectedDisplayId(displayId);
    },
  };
};

export const createWindowPlacementRequestGuard = () => {
  const generations = new Map<string, number>();
  return {
    begin(windowKey: string): number {
      const generation = (generations.get(windowKey) ?? 0) + 1;
      generations.set(windowKey, generation);
      return generation;
    },
    isCurrent(windowKey: string, generation: number): boolean {
      return generations.get(windowKey) === generation;
    },
  };
};

export const waitForFullScreenState = (
  window: BrowserWindow,
  fullScreen: boolean,
  signal?: AbortSignal,
  timeoutMs = FULLSCREEN_TRANSITION_TIMEOUT_MS,
): Promise<boolean> => {
  if (signal?.aborted || window.isDestroyed()) return Promise.resolve(false);
  if (window.isFullScreen() === fullScreen) return Promise.resolve(true);

  return new Promise((resolve) => {
    let settled = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      if (timeout !== undefined) clearTimeout(timeout);
      try {
        window.removeListener("enter-full-screen", onStateChanged);
        window.removeListener("leave-full-screen", onStateChanged);
        window.removeListener("closed", onClosed);
      } catch {
        // A destroyed native window no longer accepts listener cleanup.
      }
      signal?.removeEventListener("abort", onAborted);
      resolve(result);
    };
    const onStateChanged = () => {
      if (window.isDestroyed()) {
        finish(false);
        return;
      }
      if (window.isFullScreen() === fullScreen) finish(true);
    };
    const onClosed = () => finish(false);
    const onAborted = () => finish(false);
    window.on("enter-full-screen", onStateChanged);
    window.on("leave-full-screen", onStateChanged);
    window.on("closed", onClosed);
    signal?.addEventListener("abort", onAborted, { once: true });
    timeout = setTimeout(() => {
      if (!window.isDestroyed() && window.isFullScreen() === fullScreen) {
        finish(true);
      } else {
        finish(false);
      }
    }, timeoutMs);

    if (signal?.aborted || window.isDestroyed()) {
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
  if (!window || window.isDestroyed() || !isCurrentWindow(window)) {
    return "window-not-open";
  }

  const previousOperation = placementOperations.get(window);
  previousOperation?.abortController.abort();
  const operation: PlacementOperation = {
    generation: (previousOperation?.generation ?? 0) + 1,
    abortController: new AbortController(),
  };
  placementOperations.set(window, operation);
  const isLatest = () =>
    !window.isDestroyed() &&
    isCurrentWindow(window) &&
    placementOperations.get(window) === operation;
  const currentResult = (): WindowPlacementResult | null => {
    if (placementOperations.get(window) !== operation) return "superseded";
    if (window.isDestroyed() || !isCurrentWindow(window)) return "window-not-open";
    return null;
  };

  try {
    if (!getDisplayById(displayId)) return "display-unavailable";

    if (window.isFullScreen() && getActualDisplayId(window) === displayId) {
      saveDisplayPreference(displayId);
      return "placed";
    }

    if (window.isFullScreen()) {
      const leftFullScreen = await waitForFullScreenState(
        window,
        false,
        operation.abortController.signal,
      );
      const result = currentResult();
      if (result) return result;
      if (!leftFullScreen) return "placement-failed";
    }

    let targetDisplay = getDisplayById(displayId);
    if (!targetDisplay) {
      if (isLatest()) {
        await waitForFullScreenState(
          window,
          true,
          operation.abortController.signal,
        );
      }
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
      if (isLatest()) {
        await waitForFullScreenState(
          window,
          true,
          operation.abortController.signal,
        );
      }
      return currentResult() ?? "placement-failed";
    }

    const resultAfterBounds = currentResult();
    if (resultAfterBounds) return resultAfterBounds;
    targetDisplay = getDisplayById(displayId);
    if (!targetDisplay) {
      await waitForFullScreenState(
        window,
        true,
        operation.abortController.signal,
      );
      return currentResult() ?? "display-unavailable";
    }

    const enteredFullScreen = await waitForFullScreenState(
      window,
      true,
      operation.abortController.signal,
    );
    const resultAfterFullScreen = currentResult();
    if (resultAfterFullScreen) return resultAfterFullScreen;
    if (!enteredFullScreen) return "placement-failed";
    if (!getDisplayById(displayId)) return "display-unavailable";
    if (getActualDisplayId(window) !== displayId) return "placement-failed";

    saveDisplayPreference(displayId);
    return "placed";
  } finally {
    if (placementOperations.get(window) === operation) {
      placementOperations.delete(window);
    }
  }
};

export const setupDisplayWindowFailureListeners = (
  window: BrowserWindow,
  onFailure: (message: string) => void,
): (() => void) => {
  const webContents = window.webContents;
  if (window.isDestroyed() || webContents.isDestroyed()) return () => undefined;

  const onFailedLoad = (
    _event: Electron.Event,
    errorCode: number,
    errorDescription: string,
    _validatedURL: string,
    isMainFrame: boolean,
  ) => {
    // Electron reports aborted navigations during renderer redirects as -3.
    // A superseded main-frame navigation can fail after the replacement has
    // already started. Keep that late event from failing the active attempt.
    const currentMainFrameStillLoading = typeof webContents.isLoadingMainFrame === "function" &&
      webContents.isLoadingMainFrame();
    if (isMainFrame && errorCode !== -3 && !currentMainFrameStillLoading) {
      onFailure(`The display could not load: ${errorDescription}`);
    }
  };
  const onRenderProcessGone = (
    _event: Electron.Event,
    details: { reason: string; exitCode: number },
  ) => {
    onFailure(`The display stopped responding (${details.reason}).`);
  };
  webContents.on("did-fail-load", onFailedLoad);
  webContents.on("render-process-gone", onRenderProcessGone);
  return () => {
    try {
      if (window.isDestroyed() || webContents.isDestroyed()) return;
      webContents.removeListener("did-fail-load", onFailedLoad);
      webContents.removeListener("render-process-gone", onRenderProcessGone);
    } catch {
      // Destruction may happen between the native liveness check and removal.
    }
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
  return () => {
    if (!window.isDestroyed()) window.removeListener("closed", onClosed);
  };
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

  if (!config.deferLoad) {
    void loadDisplayWindow(window, config).catch(() => undefined);
  }

  return window;
};

export const loadDisplayWindow = (
  window: BrowserWindow,
  config: Pick<WindowConfig, "route" | "isDev" | "dirname">,
): Promise<void> => {
  if (window.isDestroyed()) return Promise.reject(new Error("Display window is closed."));
  if (config.isDev) {
    const hashRoute = config.route.startsWith("#")
      ? config.route
      : `#${config.route}`;
    return Promise.resolve(
      window.loadURL(`https://local.worshipsync.net:3000${hashRoute}`),
    );
  }
  return Promise.resolve(
    window.loadFile(join(config.dirname, "../renderer/index.html"), {
      hash: config.route,
    }),
  );
};

export const setupReadyToShow = (
  window: BrowserWindow,
  windowType: WindowType,
  windowStateManager: any,
  options: {
    isCurrentWindow?: () => boolean;
    saveWindowState?: boolean;
    validatePlacement?: () => boolean;
    applyAlwaysOnTopPolicy?: () => void;
    onMainFrameLoadStarted?: () => number | null;
    onMainFrameLoaded?: (loadAttemptId: number) => void;
    onReady?: (loadAttemptId: number) => void;
    onFailure?: (message: string, loadAttemptId: number) => void;
  } = {},
): (() => void) => {
  let disposed = false;
  let startupTimer: ReturnType<typeof setTimeout> | null = null;
  let loadAttemptId = 1;
  let hasMainFrameLoaded = false;
  let hasInitialPaint = false;
  let readinessStartedForAttempt = 0;
  let observedMainFrameNavigation = false;
  let initialNativeReadinessComplete = false;
  const readinessAbortController = new AbortController();
  const webContents = window.webContents;
  const isCurrent = () => !disposed && (options.isCurrentWindow?.() ?? true);
  const isCurrentAttempt = (attempt: number) => isCurrent() && attempt === loadAttemptId;
  const turnAlwaysOnTopOff = () => {
    setAlwaysOnTopSafely(window, false);
  };
  const clearStartupTimer = () => {
    if (startupTimer !== null) {
      clearTimeout(startupTimer);
      startupTimer = null;
    }
  };
  const startStartupTimer = (attempt: number) => {
    clearStartupTimer();
    startupTimer = setTimeout(() => {
      startupTimer = null;
      if (!window.isDestroyed() && isCurrentAttempt(attempt)) {
        options.onFailure?.("The display did not finish opening.", attempt);
      }
    }, DISPLAY_WINDOW_STARTUP_TIMEOUT_MS);
  };
  const onMainFrameLoadStarted = (
    _event: Electron.Event,
    _navigationUrl: string,
    isInPlace: boolean,
    isMainFrame: boolean,
  ) => {
    if (!isMainFrame || isInPlace) return;
    if (options.onMainFrameLoadStarted) {
      const nextAttempt = options.onMainFrameLoadStarted();
      if (nextAttempt === null) return;
      loadAttemptId = nextAttempt;
    } else if (observedMainFrameNavigation) {
      loadAttemptId += 1;
    }
    observedMainFrameNavigation = true;
    hasMainFrameLoaded = false;
    readinessStartedForAttempt = 0;
    startStartupTimer(loadAttemptId);
  };
  const onMainFrameLoaded = () => {
    const currentAttempt = loadAttemptId;
    hasMainFrameLoaded = true;
    options.onMainFrameLoaded?.(currentAttempt);
    if (initialNativeReadinessComplete) {
      clearStartupTimer();
      if (isCurrentAttempt(currentAttempt)) options.onReady?.(currentAttempt);
      return;
    }
    startReadinessWhenComplete(currentAttempt);
  };
  const onReadyToShow = () => {
    hasInitialPaint = true;
    startReadinessWhenComplete(loadAttemptId);
  };
  const startReadinessWhenComplete = (attempt: number) => {
    if (
      readinessStartedForAttempt === attempt ||
      !hasMainFrameLoaded ||
      !hasInitialPaint ||
      window.isDestroyed() ||
      !isCurrentAttempt(attempt)
    ) {
      return;
    }
    readinessStartedForAttempt = attempt;
    clearStartupTimer();
    void (async () => {
      try {
        if (initialNativeReadinessComplete) {
          if (isCurrentAttempt(attempt)) options.onReady?.(attempt);
          return;
        }
        if (options.validatePlacement && !options.validatePlacement()) {
          turnAlwaysOnTopOff();
          options.onFailure?.("The selected display is no longer available.", attempt);
          return;
        }
        window.show();
        window.focus();
        window.moveTop();
        const enteredFullScreen = await waitForFullScreenState(
          window,
          true,
          readinessAbortController.signal,
        );
        if (!enteredFullScreen || window.isDestroyed() || !isCurrentAttempt(attempt)) {
          if (!window.isDestroyed() && isCurrentAttempt(attempt)) {
            turnAlwaysOnTopOff();
            options.onFailure?.("The display could not enter fullscreen.", attempt);
          }
          return;
        }
        if (options.validatePlacement && !options.validatePlacement()) {
          turnAlwaysOnTopOff();
          options.onFailure?.("The selected display is no longer available.", attempt);
          return;
        }
        options.applyAlwaysOnTopPolicy?.();
        window.moveTop();
        if (options.saveWindowState !== false) {
          windowStateManager.saveWindowState(windowType, window);
        }
        initialNativeReadinessComplete = true;
        options.onReady?.(attempt);
      } catch (error) {
        if (!isCurrentAttempt(attempt)) return;
        turnAlwaysOnTopOff();
        options.onFailure?.(
          error instanceof Error ? error.message : "The display could not open.",
          attempt,
        );
      }
    })();
  };
  if (window.isDestroyed() || webContents.isDestroyed()) return () => undefined;
  webContents.on("did-start-navigation", onMainFrameLoadStarted);
  webContents.on("did-finish-load", onMainFrameLoaded);
  window.once("ready-to-show", onReadyToShow);
  startStartupTimer(loadAttemptId);

  return () => {
    disposed = true;
    readinessAbortController.abort();
    try {
      if (!window.isDestroyed()) {
        window.removeListener("ready-to-show", onReadyToShow);
      }
      if (!webContents.isDestroyed()) {
        webContents.removeListener("did-start-navigation", onMainFrameLoadStarted);
        webContents.removeListener("did-finish-load", onMainFrameLoaded);
      }
    } catch {
      // Window and webContents can be destroyed before their lifecycle cleanup.
    }
    clearStartupTimer();
    turnAlwaysOnTopOff();
  };
};

export const focusWindow = async (
  window: BrowserWindow | null,
  getAlwaysOnTopEnabled: () => boolean = () => true,
  isCurrentWindow: () => boolean = () => true,
): Promise<boolean> => {
  if (!window || window.isDestroyed() || !isCurrentWindow()) return false;

  if (!window.isFullScreen() && !(await waitForFullScreenState(window, true))) {
    return false;
  }
  if (window.isDestroyed() || !isCurrentWindow()) return false;
  applyAlwaysOnTopPolicy(window, getAlwaysOnTopEnabled());
  window.show();
  window.focus();
  window.moveTop();

  return true;
};
