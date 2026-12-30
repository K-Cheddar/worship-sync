import {
  app,
  net,
  BrowserWindow,
  nativeImage,
  desktopCapturer,
  ipcMain,
  screen,
  protocol,
  session,
  dialog,
  Menu,
  shell,
  type WebContents,
  type NativeImage,
  type MenuItemConstructorOptions,
  type OpenDialogOptions,
} from "electron";
import { join, dirname } from "node:path";
import {
  access as accessFile,
  stat as statFile,
  type FileHandle,
} from "node:fs/promises";
import { cpus, freemem, totalmem } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  createReadStream,
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { Readable } from "node:stream";
import updaterPkg from "electron-updater";

import {
  BUILT_IN_WINDOW_KEYS,
  WindowStateManager,
  type WindowType,
} from "./windowState";
import {
  createAppWindowWebPreferences,
  createDisplayWindow,
  getBackgroundThrottlingForRole,
  setupWindowEventListeners,
  setupReadyToShow,
  focusWindow,
  applyAlwaysOnTopPolicy,
  resolveAlwaysOnTopForSurface,
  setupAlwaysOnTopPolicy,
  getFailedWindowRecoveryAction,
  createDisplayWindowPlacementTracker,
  createWindowPlacementRequestGuard,
  placeWindowOnDisplay,
  setupDisplayWindowFailureListeners,
  loadDisplayWindow,
  type WindowPlacementResult,
  setupSharedSessionWindowOpenHandler,
  WORSHIPSYNC_SESSION_PARTITION,
} from "./windowHelpers";
import { buildAppCspHeader, shouldAttachAppCsp } from "./appCsp";
import { buildLocalAssetCorsHeaders } from "./localAssetCors";
import {
  getDisplayWindow,
  setDisplayWindow,
  requestDisplayWindowClose,
  clearDisplayWindowIfMatches,
  hasDisplayWindow,
  listDisplayWindowKeys,
  getDisplayWindowStatus,
  waitForDisplayWindowReadiness,
  markDisplayWindowReady,
  markDisplayWindowMainFrameLoaded,
  markDisplayWindowNavigationStarted,
  beginDisplayWindowLoad,
  getDisplayWindowLoadAttemptId,
  markDisplayWindowFailed,
  addDisplayWindowCleanup,
} from "./displayWindowStore";
import {
  MEDIA_CACHE_MAX_URLS_PER_REQUEST,
  MediaCacheManager,
} from "./mediaCache";
import {
  buildLocalAssetProtocolUrl,
  LocalAssetStore,
  type LocalAssetImport,
  type LocalAssetMetadata,
} from "./localAssetStore";
import { VideoDownloader } from "./videoDownloader";
import { VideoDownloadPreferencesStore } from "./videoDownloadPreferences";
import { resolveVideoToolPaths } from "./videoDownloaderBinaries";
import { registerVideoDownloaderIpc } from "./videoDownloaderIpc";
import { registerMediaRevealIpc } from "./mediaRevealIpc";
import { registerElectronFindInPageIpc } from "./findInPage";
import {
  DESKTOP_AUTH_CALLBACK_CHANNEL,
  WORSHIPSYNC_PROTOCOL_SCHEME,
  findDesktopAuthProtocolArg,
  parseDesktopAuthCallbackUrl,
  parseDesktopRouteCallbackUrl,
  type DesktopAuthCallbackPayload,
} from "./desktopAuth";
import { assertAllowedOpenExternalUrl } from "./openExternalUrlAllowlist";
import { shouldRebuildWindowForSurface } from "./windowSurfaceChange";
import { scheduleOwnedWindowRestoration } from "./windowRestoration";
import { createAppShutdownLifecycle } from "./appShutdownLifecycle";
import {
  isNewerVersion,
  shouldForwardUpdaterErrorToRenderer,
} from "./updaterHelpers";
import {
  isTrustedControllerIpcSender,
  isTrustedDesktopCaptureIpcSender,
  isTrustedWorshipSyncIpcSender,
} from "./ipcSenderAuthorization";
import {
  CHAT_TASKBAR_OVERLAY_BADGES,
  bindChatTaskbarLifecycle,
  createChatTaskbarController,
  findChatTaskbarOverlayIconPath,
  registerChatTaskbarIpcHandlers,
  type ChatTaskbarOverlayIcons,
} from "./chatTaskbar";
import { createLyricsImportService } from "../../lyricsImport.js";
import {
  createUnavailablePreparedVideoMetrics,
  getPreparedVideoMetricsForRenderer,
  normalizePreparedVideoMetrics,
  PreparedVideoMetricsSampler,
  type PreparedVideoMetricsResponse,
} from "./preparedVideoMetrics";
import {
  createResourceGovernorState,
  registerResourceGovernorSubscriber,
  subscribeResourceGovernorToPreparedMetrics,
} from "./resourceGovernor";
import { SUPPORTED_VIDEO_EXTENSIONS } from "../src/utils/mediaFileTypes";

const { autoUpdater } = updaterPkg;

/** Matches `publish` in `electron-builder.config.js`. */
const DESKTOP_RELEASE_OWNER = "K-Cheddar";
const DESKTOP_RELEASE_REPO = "worship-sync";
const DESKTOP_RELEASE_API_URL = `https://api.github.com/repos/${DESKTOP_RELEASE_OWNER}/${DESKTOP_RELEASE_REPO}/releases/latest`;
const DESKTOP_RELEASE_PAGE_URL = `https://github.com/${DESKTOP_RELEASE_OWNER}/${DESKTOP_RELEASE_REPO}/releases/latest`;

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const isDev = process.env.NODE_ENV === "development" || !app.isPackaged;

const localLyricsImportService = createLyricsImportService();

type LocalGeniusSearchQuery = {
  trackName?: unknown;
  artistName?: unknown;
  albumName?: unknown;
};

const getTrimmedQueryValue = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
};

const normalizeLocalGeniusSearchQuery = (
  query: LocalGeniusSearchQuery,
): Record<string, string> => {
  const trackName = getTrimmedQueryValue(query.trackName);
  if (!trackName) {
    throw new Error("A song title is required to search Genius locally.");
  }

  const artistName = getTrimmedQueryValue(query.artistName);
  const albumName = getTrimmedQueryValue(query.albumName);
  return {
    track_name: trackName,
    ...(artistName ? { artist_name: artistName } : {}),
    ...(albumName ? { album_name: albumName } : {}),
  };
};

/**
 * In-app auto-updates on macOS require Apple code signing + notarization.
 * Until that is configured, keep the updater off by default and ship the GitHub download path instead.
 * Set `WORSHIPSYNC_MAC_USE_AUTO_UPDATE=1` when signed builds should use electron-updater again.
 */
const useElectronAutoUpdaterInMain = (): boolean =>
  !isDev &&
  (process.platform !== "darwin" ||
    process.env.WORSHIPSYNC_MAC_USE_AUTO_UPDATE === "1");

/**
 * Get the icon path for the current platform
 * Tries multiple locations to find the icon file
 */
const getIconPath = (): string | undefined => {
  const iconName = process.platform === "win32" ? "icon.ico" : "icon.png";

  // Try different paths in order of preference
  const possiblePaths = [
    // Production: electron-builder puts buildResources in app resources
    join(process.resourcesPath || app.getAppPath(), "buildResources", iconName),
    // Development: from dist-electron/main, go up to client/buildResources
    join(__dirname, "../../buildResources", iconName),
    // Alternative: from app path
    join(app.getAppPath(), "buildResources", iconName),
    // Fallback: try relative to __dirname
    join(__dirname, "../buildResources", iconName),
  ];

  // Return the first path that exists
  for (const path of possiblePaths) {
    if (existsSync(path)) {
      return path;
    }
  }

  // If no icon found, return undefined (Electron will use default)
  console.warn(`Icon not found. Tried paths: ${possiblePaths.join(", ")}`);
  return undefined;
};

const getChatTaskbarOverlayIcons = (): ChatTaskbarOverlayIcons => {
  const overlayIcons: ChatTaskbarOverlayIcons = {
    "1": null,
    "2": null,
    "3": null,
    "4": null,
    "5": null,
    "6": null,
    "7": null,
    "8": null,
    "9": null,
    "9+": null,
  };
  if (process.platform !== "win32") return overlayIcons;

  for (const badge of CHAT_TASKBAR_OVERLAY_BADGES) {
    const iconPath = findChatTaskbarOverlayIconPath(
      {
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
        mainDirectory: __dirname,
        exists: existsSync,
      },
      badge,
    );
    if (!iconPath) {
      console.warn(
        `Chat taskbar overlay icon ${badge} was not found in build resources.`,
      );
      continue;
    }

    try {
      const overlayIcon = nativeImage.createFromPath(iconPath);
      if (overlayIcon.isEmpty()) {
        console.warn(
          `Chat taskbar overlay icon could not be loaded: ${iconPath}`,
        );
        continue;
      }
      overlayIcons[badge] = overlayIcon;
    } catch {
      console.warn(`Chat taskbar overlay icon could not be loaded: ${iconPath}`);
    }
  }

  return overlayIcons;
};

/** Attach native editing and spellcheck actions to the interactive controller window. */
function setupContextMenu(webContents: WebContents): void {
  webContents.on("context-menu", (_event, params) => {
    const win = BrowserWindow.fromWebContents(webContents);
    if (!win || win.isDestroyed()) return;
    const template: MenuItemConstructorOptions[] = [];
    const editFlags = params.editFlags;
    if (params.isEditable && (editFlags.canUndo || editFlags.canRedo)) {
      if (editFlags.canUndo) template.push({ role: "undo", label: "Undo" });
      if (editFlags.canRedo) template.push({ role: "redo", label: "Redo" });
      template.push({ type: "separator" });
    }
    if (params.misspelledWord) {
      for (const suggestion of params.dictionarySuggestions || []) {
        template.push({
          label: suggestion,
          click: () => webContents.replaceMisspelling(suggestion),
        });
      }
      if (params.dictionarySuggestions?.length) {
        template.push({ type: "separator" });
      }
      template.push({
        label: "Add to Dictionary",
        click: () => webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
      });
      template.push({ type: "separator" });
    }
    if (params.isEditable) {
      if (editFlags.canCut) template.push({ role: "cut", label: "Cut" });
      if (editFlags.canCopy) template.push({ role: "copy", label: "Copy" });
      if (editFlags.canPaste) {
        template.push({ role: "paste", label: "Paste" });
        template.push({ role: "pasteAndMatchStyle", label: "Paste as plain text" });
      }
      if (template.length) template.push({ type: "separator" });
    } else if (params.selectionText) {
      template.push({ role: "copy", label: "Copy" });
      template.push({ type: "separator" });
    }
    template.push({ role: "selectAll", label: "Select All" });
    const menu = Menu.buildFromTemplate(template);
    menu.popup({ window: win });
  });
}

// Allow self-signed certificates in development
if (isDev) {
  app.commandLine.appendSwitch("ignore-certificate-errors");
  app.commandLine.appendSwitch("ignore-ssl-errors");
}

// Register custom protocol scheme as privileged (must be done before app is ready)
protocol.registerSchemesAsPrivileged([
  {
    scheme: "media-cache",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true, // Required for video elements to work with custom protocols
      bypassCSP: true, // Bypass CSP for custom protocol
    },
  },
  {
    scheme: "worshipsync-media",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      // Match media-cache: Chromium AND-combines header CSP with the index.html
      // meta policy, so local media fails unless the scheme can bypass CSP.
      bypassCSP: true,
    },
  },
]);

// Set different userData path in development to separate dev and production data
if (!app.isPackaged) {
  app.setPath("userData", join(app.getPath("userData"), "dev"));
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

app.on("second-instance", (_event, argv) => {
  const protocolUrl = findDesktopAuthProtocolArg(argv);
  if (protocolUrl) {
    handleDesktopAuthProtocolUrl(protocolUrl);
    return;
  }
  focusMainWindow();
});

app.on("open-url", (event, targetUrl) => {
  event.preventDefault();
  handleDesktopAuthProtocolUrl(targetUrl);
});

let mainWindow: BrowserWindow | null = null;
registerElectronFindInPageIpc(ipcMain, () => mainWindow);
const chatTaskbarController = createChatTaskbarController({
  platform: process.platform,
  getWindow: () => mainWindow,
  overlayIcons: getChatTaskbarOverlayIcons(),
});
let windowStateManager: WindowStateManager;
let mediaCacheManager: MediaCacheManager;
let localAssetStore: LocalAssetStore;
let videoDownloadPreferencesStore: VideoDownloadPreferencesStore | null = null;
let videoDownloader: VideoDownloader | null = null;
let localVideoCaptureHost: BrowserWindow | null = null;
let isUploadInProgress = false;
let isAppClosing = false;
let cancelPendingDisplayRestoration: () => void = () => undefined;
const appShutdownLifecycle = createAppShutdownLifecycle({
  getControllerWindow: () => mainWindow,
  hasVideoDownloader: () => Boolean(videoDownloader),
  shutdownVideoDownloader: async () => {
    await videoDownloader?.shutdown();
  },
  requestAppQuit: () => app.quit(),
  onControllerCloseCommitted: () => {
    isAppClosing = true;
    cancelPendingDisplayRestoration();
    cancelPendingDisplayRestoration = () => undefined;
  },
  onShutdownError: (error) => {
    console.error("Failed to shut down the video downloader:", error);
  },
});
let pendingDesktopAuthCallback: DesktopAuthCallbackPayload | null = null;
let desktopAuthListenerReady = false;
const notifyWindowStateChanged = () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("window-state-changed");
  }
};
const notifyDisplaysChanged = () => {
  BrowserWindow.getAllWindows().forEach((window) => {
    if (!window.isDestroyed()) window.webContents.send("displays-changed");
  });
};

const assertControllerIpcSender = (sender: WebContents): void => {
  if (!isTrustedControllerIpcSender(sender, mainWindow)) {
    throw new Error(
      "This action is only available from the controller window.",
    );
  }
};

const isDirectoryAvailable = async (path: string) => {
  try {
    await accessFile(path);
    return (await statFile(path)).isDirectory();
  } catch {
    return false;
  }
};

registerVideoDownloaderIpc({
  ipcMain,
  assertControllerSender: assertControllerIpcSender,
  notifyLocalVideoChanged: (assetId) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send("local-video-asset-changed", assetId);
    }
  },
  getDownloader: () => videoDownloader,
  getLocalAssetStore: () => localAssetStore ?? null,
  getPreferencesStore: () => videoDownloadPreferencesStore,
  selectVideoFile: async (sender) => {
    const parent = BrowserWindow.fromWebContents(sender);
    const options: OpenDialogOptions = {
      title: "Link a video file",
      properties: ["openFile"],
      filters: [{ name: "Video files", extensions: [...SUPPORTED_VIDEO_EXTENSIONS] }],
    };
    const result = await (parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options));
    return result.canceled ? undefined : result.filePaths[0];
  },
  selectVideoDirectory: async (sender, defaultPath) => {
    const parent = BrowserWindow.fromWebContents(sender);
    const defaultIsAvailable = defaultPath ? await isDirectoryAvailable(defaultPath) : false;
    const options: OpenDialogOptions = {
      title: "Choose video download folder",
      ...(defaultIsAvailable && defaultPath ? { defaultPath } : {}),
      properties: ["openDirectory", "createDirectory"],
    };
    const result = await (parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options));
    return result.canceled ? undefined : result.filePaths[0];
  },
  isDirectoryAvailable,
});

app.on("before-quit", (event) => {
  appShutdownLifecycle.handleBeforeQuit(event);
});

const assertMediaCacheIpcSender = (sender: WebContents): void => {
  const knownWindows = [
    mainWindow,
    localVideoCaptureHost,
    ...listDisplayWindowKeys().map(
      (windowKey) => getDisplayWindow(windowKey) as BrowserWindow | null,
    ),
  ];
  if (!isTrustedWorshipSyncIpcSender(sender, knownWindows)) {
    throw new Error("This action is only available from a WorshipSync renderer.");
  }
};

const getPreparedVideoWindowLabels = () => {
  const labelsByPid = new Map<number, string[]>();
  const addWindowLabel = (window: BrowserWindow | null, label: string) => {
    if (!window || window.isDestroyed()) return;
    const pid = window.webContents.getOSProcessId();
    if (!Number.isInteger(pid) || pid <= 0) return;
    const labels = labelsByPid.get(pid) ?? [];
    if (!labels.includes(label)) labels.push(label);
    labelsByPid.set(pid, labels);
  };
  addWindowLabel(mainWindow, "Controller renderer");
  addWindowLabel(localVideoCaptureHost, "Video capture utility renderer");
  listDisplayWindowKeys().forEach((windowKey) => {
    addWindowLabel(
      getDisplayWindow(windowKey) as BrowserWindow | null,
      `${windowKey === "projector" ? "Projector" : windowKey === "monitor" ? "Monitor" : windowKey} renderer`,
    );
  });
  return labelsByPid;
};

let latestPreparedVideoMetrics: PreparedVideoMetricsResponse | undefined;
const preparedVideoMetricsSampler = new PreparedVideoMetricsSampler<PreparedVideoMetricsResponse>(
  () => {
    try {
      const metrics = app.getAppMetrics();
      const result = normalizePreparedVideoMetrics({
        rendererPid: mainWindow && !mainWindow.isDestroyed()
          ? mainWindow.webContents.getOSProcessId()
          : undefined,
        metrics,
        labelsByPid: getPreparedVideoWindowLabels(),
        timestamp: Date.now(),
      });
      for (const metric of result.processes ?? []) {
        if (metric.pid === process.pid && !metric.labels.includes("Main process")) {
          metric.labels.push("Main process");
        }
        if (metric.processType.toLowerCase().includes("gpu")) metric.labels.push("GPU process");
        if (metric.processType.toLowerCase().includes("utility")) metric.labels.push("Utility process");
        if (metric.name?.toLowerCase().includes("video capture")) metric.labels.push("Video capture process");
        if (metric.name && !metric.labels.includes(metric.name)) metric.labels.push(metric.name);
        if (metric.serviceName && !metric.labels.includes(metric.serviceName)) metric.labels.push(metric.serviceName);
      }
      latestPreparedVideoMetrics = result;
      return result;
    } catch (error) {
      const unavailable = createUnavailablePreparedVideoMetrics(
        "metric_unsupported",
        `Electron metrics unavailable: ${(error as Error).message}`,
        Date.now(),
      );
      latestPreparedVideoMetrics = unavailable;
      return unavailable;
    }
  },
  4000,
);
const preparedVideoMetricSubscribers = new Map<number, WebContents>();
const resourceGovernorSubscribers = new Map<number, WebContents>();
const preparedVideoMetricSenderCleanup = new Map<number, () => void>();
let preparedVideoMetricsRuntimeUnsubscribe: (() => void) | undefined;
let lastBroadcastResourcePolicy = "";
let resourceGovernorState = createResourceGovernorState("auto", {
  logicalCpuCount: cpus().length,
  totalMemoryMB: totalmem() / (1024 * 1024),
});

const sendToSubscribers = <T,>(
  subscribers: Map<number, WebContents>,
  channel: string,
  value: T | ((sender: WebContents) => T),
): void => {
  subscribers.forEach((sender, id) => {
    if (sender.isDestroyed()) {
      subscribers.delete(id);
      return;
    }
    sender.send(channel, typeof value === "function" ? (value as (sender: WebContents) => T)(sender) : value);
  });
};

const ensurePreparedVideoMetricsRuntime = (): void => {
  if (preparedVideoMetricsRuntimeUnsubscribe) return;
  const logicalCpuCount = cpus().length;
  preparedVideoMetricsRuntimeUnsubscribe = preparedVideoMetricsSampler.subscribe((metrics) => {
    sendToSubscribers(
      preparedVideoMetricSubscribers,
      "prepared-video-metrics",
      (sender) => getPreparedVideoMetricsForRenderer(metrics, sender.getOSProcessId()),
    );
  });
  const stopGovernor = subscribeResourceGovernorToPreparedMetrics(
    preparedVideoMetricsSampler,
    {
      initialState: resourceGovernorState,
      logicalCpuCount,
      totalMemoryMB: totalmem() / (1024 * 1024),
      getSystemMemoryUsedPercent: () => {
        const memoryTotal = totalmem();
        return memoryTotal > 0 ? ((memoryTotal - freemem()) / memoryTotal) * 100 : undefined;
      },
      onState: (state) => {
        resourceGovernorState = state;
        const policySignature = JSON.stringify(state.policy);
        if (policySignature === lastBroadcastResourcePolicy) return;
        lastBroadcastResourcePolicy = policySignature;
        sendToSubscribers(resourceGovernorSubscribers, "resource-governor-policy", state.policy);
      },
    },
  );
  const stopMetricsBroadcast = preparedVideoMetricsRuntimeUnsubscribe;
  preparedVideoMetricsRuntimeUnsubscribe = () => {
    stopGovernor();
    stopMetricsBroadcast?.();
  };
};

const cleanupPreparedVideoMetricSender = (sender: WebContents): void => {
  preparedVideoMetricSubscribers.delete(sender.id);
  resourceGovernorSubscribers.delete(sender.id);
  const cleanup = preparedVideoMetricSenderCleanup.get(sender.id);
  if (cleanup) sender.removeListener("destroyed", cleanup);
  preparedVideoMetricSenderCleanup.delete(sender.id);
  if (
    preparedVideoMetricSubscribers.size === 0 &&
    resourceGovernorSubscribers.size === 0
  ) {
    preparedVideoMetricsRuntimeUnsubscribe?.();
    preparedVideoMetricsRuntimeUnsubscribe = undefined;
  }
};

const releasePreparedVideoMetricSenderIfUnused = (sender: WebContents): void => {
  if (preparedVideoMetricSubscribers.has(sender.id) || resourceGovernorSubscribers.has(sender.id)) return;
  const cleanup = preparedVideoMetricSenderCleanup.get(sender.id);
  if (cleanup) sender.removeListener("destroyed", cleanup);
  preparedVideoMetricSenderCleanup.delete(sender.id);
  if (preparedVideoMetricSubscribers.size === 0 && resourceGovernorSubscribers.size === 0) {
    preparedVideoMetricsRuntimeUnsubscribe?.();
    preparedVideoMetricsRuntimeUnsubscribe = undefined;
  }
};

const registerPreparedVideoMetricSender = (sender: WebContents): void => {
  if (!preparedVideoMetricSenderCleanup.has(sender.id)) {
    const cleanup = () => cleanupPreparedVideoMetricSender(sender);
    preparedVideoMetricSenderCleanup.set(sender.id, cleanup);
    sender.once("destroyed", cleanup);
  }
  ensurePreparedVideoMetricsRuntime();
};

const notifyDesktopAuthCallback = (
  payload: DesktopAuthCallbackPayload,
): void => {
  pendingDesktopAuthCallback = payload;
  if (
    desktopAuthListenerReady &&
    mainWindow &&
    !mainWindow.isDestroyed() &&
    !mainWindow.webContents.isDestroyed()
  ) {
    mainWindow.webContents.send(DESKTOP_AUTH_CALLBACK_CHANNEL, payload);
    pendingDesktopAuthCallback = null;
  }
};

const focusMainWindow = (): void => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
};

const buildMainWindowRouteUrl = (route: string): string => {
  const normalizedRoute = route.startsWith("/") ? route : `/${route}`;
  const hashRoute = `#${normalizedRoute}`;
  if (isDev) {
    return `https://local.worshipsync.net:3000/${hashRoute}`;
  }
  const indexPath = join(__dirname, "../renderer/index.html");
  return `${pathToFileURL(indexPath).toString()}${hashRoute}`;
};

const navigateMainWindowToRoute = (route: string): void => {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  const targetUrl = buildMainWindowRouteUrl(route);
  void mainWindow.loadURL(targetUrl).catch((error) => {
    console.error("Could not navigate main window to route:", error);
  });
  focusMainWindow();
};

const handleDesktopAuthProtocolUrl = (targetUrl: string): void => {
  const routePayload = parseDesktopRouteCallbackUrl(targetUrl);
  if (routePayload) {
    navigateMainWindowToRoute(routePayload.route);
    return;
  }
  const payload = parseDesktopAuthCallbackUrl(targetUrl);
  if (!payload) {
    return;
  }
  notifyDesktopAuthCallback(payload);
  focusMainWindow();
};

const registerWorshipSyncProtocolClient = (): void => {
  if (process.defaultApp && process.argv.length >= 2) {
    app.setAsDefaultProtocolClient(
      WORSHIPSYNC_PROTOCOL_SCHEME,
      process.execPath,
      [process.argv[1]],
    );
    return;
  }
  app.setAsDefaultProtocolClient(WORSHIPSYNC_PROTOCOL_SCHEME);
};

/**
 * Route a window key opens. Built-ins keep their original routes; a display
 * output opens its surface route with the output named in the query string.
 *
 * The renderer supplies only a key and a surface, never a URL: this stays the
 * single place that decides what a display window is allowed to load.
 */
const getRouteForWindow = (
  windowKey: string,
  surface?: string,
): string | null => {
  // Built-ins name their display too. Without the query, resolveOutputForScreen
  // takes the first enabled display of the type in registry order, so reordering
  // Lobby above Projector would silently repoint this window.
  if (windowKey === "projector") return "/projector-full?output=projector";
  if (windowKey === "monitor") return "/monitor?output=monitor";
  if (windowKey === "board") return "/boards/display";
  if (!/^[A-Za-z0-9_-]+$/.test(windowKey)) return null;
  const base =
    surface === "monitor"
      ? "/monitor"
      : surface === "stream"
        ? "/stream"
        : surface === "projector"
          ? "/projector-full"
          : null;
  if (!base) return null;
  return `${base}?output=${encodeURIComponent(windowKey)}`;
};

/**
 * Open (or focus) a display window for a key.
 *
 * Replaces the per-surface creators: window state, context menu, and teardown
 * are identical for every display window, and only the route differs.
 */
const getDisplayById = (displayId: number): Electron.Display | undefined =>
  screen.getAllDisplays().find((display) => display.id === displayId);

const getActualDisplayId = (window: BrowserWindow): number | undefined => {
  if (window.isDestroyed()) return undefined;
  return screen.getDisplayMatching(window.getBounds()).id;
};

const displayWindowPlacementTracker = createDisplayWindowPlacementTracker(
  getDisplayById,
  getActualDisplayId,
);

const getSurfaceForWindow = (
  windowKey: string,
  requestedSurface?: string,
): string | undefined => {
  const route = getRouteForWindow(
    windowKey,
    requestedSurface ?? windowStateManager.getState(windowKey).surface,
  );
  if (route?.startsWith("/projector-full")) return "projector";
  if (route?.startsWith("/monitor")) return "monitor";
  if (route?.startsWith("/stream")) return "stream";
  if (route?.startsWith("/boards/display")) return "board";
  return undefined;
};

const getAlwaysOnTopForWindow = (
  windowKey: string,
  requestedSurface?: string,
): boolean => {
  const state = windowStateManager.getState(windowKey);
  return resolveAlwaysOnTopForSurface(
    getSurfaceForWindow(windowKey, requestedSurface),
    state.alwaysOnTopPreference,
  );
};

const focusDisplayWindow = (
  windowKey: string,
  window: BrowserWindow | null,
): Promise<boolean> =>
  focusWindow(
    window,
    () => getAlwaysOnTopForWindow(windowKey),
    () => getWindowByType(windowKey) === window,
  );

const createWindowForKey = (
  windowKey: string,
  surface?: string,
  initialDisplay?: Electron.Display,
): boolean => {
  if (isAppClosing) return false;
  if (initialDisplay && !getDisplayById(initialDisplay.id)) return false;
  const existing = getDisplayWindow(windowKey) as BrowserWindow | null;
  if (existing && !existing.isDestroyed()) {
    const previousSurface = windowStateManager.getState(windowKey).surface;
    const lifecycle = getDisplayWindowStatus(windowKey);
    const failedWindowOnWrongDisplay = lifecycle?.status === "failed" && initialDisplay &&
      getActualDisplayId(existing) !== initialDisplay.id;
    if (!shouldRebuildWindowForSurface(previousSurface, surface) && !failedWindowOnWrongDisplay) {
      if (lifecycle?.status === "failed" &&
        (!initialDisplay || getActualDisplayId(existing) === initialDisplay.id)) {
        const loadAttemptId = beginDisplayWindowLoad(windowKey, existing);
        if (loadAttemptId === null) return false;
        notifyWindowStateChanged();
        try {
          existing.webContents.reload();
        } catch (error) {
          markDisplayWindowFailed(
            windowKey,
            existing,
            error instanceof Error ? error.message : "The display could not reload.",
            loadAttemptId,
          );
          notifyWindowStateChanged();
        }
        return true;
      }
      if (lifecycle?.status === "ready") {
        void focusDisplayWindow(windowKey, existing);
      }
      return true;
    }
    // The display changed render profile, so this window is on the wrong route.
    // Focusing here left the old deck on that screen until someone closed it by
    // hand, and the stale surface was persisted, so a restart put it back.
    // Disown the obsolete instance before destroy; its close callback must
    // neither persist a manual close nor clear a replacement for this key.
    clearDisplayWindowIfMatches(windowKey, existing);
    existing.destroy();
  }

  // No route means the key or surface was not something we can open; report
  // failure so the caller can tell the operator instead of silently no-opping.
  const route = getRouteForWindow(windowKey, surface);
  if (!route) return false;

  const display = initialDisplay
    ? getDisplayById(initialDisplay.id)
    : windowStateManager.getDisplayForWindow(windowKey);
  if (!display) return false;
  const bounds = windowStateManager.getWindowBounds(display);

  const newWindow = createDisplayWindow({
    bounds,
    route,
    isDev,
    dirname: __dirname,
    // Cursor hiding is applied by the authenticated projector renderer, not at
    // window create — otherwise pairing / sign-in screens lose the pointer.
    hideCursor: false,
    deferLoad: true,
  });

  windowStateManager.rememberSurface(windowKey, surface);
  setDisplayWindow(windowKey, newWindow);
  const validatePlacement = initialDisplay
    ? displayWindowPlacementTracker.register(newWindow, initialDisplay.id)
    : undefined;
  let alwaysOnTopCleanup = () => undefined;
  alwaysOnTopCleanup = setupAlwaysOnTopPolicy(newWindow, () =>
    getAlwaysOnTopForWindow(windowKey, surface),
  );
  addDisplayWindowCleanup(windowKey, newWindow, alwaysOnTopCleanup);
  notifyWindowStateChanged();

  const isCurrentWindow = () => getDisplayWindow(windowKey) === newWindow;
  let readyCleanup = () => undefined;
  let failureCleanup = () => undefined;
  const failWindow = (
    message: string,
    loadAttemptId = getDisplayWindowLoadAttemptId(windowKey, newWindow) ?? 0,
  ) => {
    if (markDisplayWindowFailed(windowKey, newWindow, message, loadAttemptId)) {
      notifyWindowStateChanged();
    }
  };
  readyCleanup = setupReadyToShow(newWindow, windowKey, windowStateManager, {
    isCurrentWindow,
    saveWindowState: !initialDisplay,
    applyAlwaysOnTopPolicy: () =>
      applyAlwaysOnTopPolicy(
        newWindow,
        getAlwaysOnTopForWindow(windowKey, surface),
      ),
    onMainFrameLoadStarted: () => {
      const loadAttemptId = markDisplayWindowNavigationStarted(windowKey, newWindow);
      if (loadAttemptId !== null) notifyWindowStateChanged();
      return loadAttemptId;
    },
    ...(validatePlacement
      ? {
          validatePlacement,
        }
      : {}),
    onMainFrameLoaded: (loadAttemptId) => {
      if (markDisplayWindowMainFrameLoaded(windowKey, newWindow, loadAttemptId)) {
        notifyWindowStateChanged();
      }
    },
    onReady: (loadAttemptId) => {
      if (markDisplayWindowReady(windowKey, newWindow, loadAttemptId)) {
        notifyWindowStateChanged();
      }
    },
    onFailure: failWindow,
  });
  addDisplayWindowCleanup(windowKey, newWindow, readyCleanup);

  failureCleanup = setupDisplayWindowFailureListeners(newWindow, failWindow);
  addDisplayWindowCleanup(windowKey, newWindow, failureCleanup);

  const closeCleanup = setupWindowEventListeners(newWindow, windowKey, windowStateManager, () => {
    // A delayed close callback belongs only to this BrowserWindow generation.
    // Surface replacement has already disowned the old window.
    const isCurrentWindow = clearDisplayWindowIfMatches(windowKey, newWindow, () => {
      // Only mark as closed if app is not closing (user manually closed the window)
      if (!isAppClosing) windowStateManager.markWindowClosed(windowKey);
    });
    if (!isCurrentWindow) return;
    notifyWindowStateChanged();
  });
  addDisplayWindowCleanup(windowKey, newWindow, closeCleanup);

  void loadDisplayWindow(newWindow, { route, isDev, dirname: __dirname }).catch(
    () => undefined,
  );

  return true;
};

const destroyLocalVideoCaptureHost = (): void => {
  const host = localVideoCaptureHost;
  localVideoCaptureHost = null;
  if (host && !host.isDestroyed()) host.destroy();
};

/**
 * Own USB capture outside the controller window so reloads and route changes do
 * not tear down the physical device or freeze live output windows. Local views
 * wait for this host's publisher before attempting Chromium capture sharing.
 */
const createLocalVideoCaptureHost = (): void => {
  if (
    isAppClosing ||
    !mainWindow ||
    mainWindow.isDestroyed() ||
    (localVideoCaptureHost && !localVideoCaptureHost.isDestroyed())
  ) {
    return;
  }

  const host = new BrowserWindow({
    width: 1,
    height: 1,
    x: -10_000,
    y: -10_000,
    show: false,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      ...createAppWindowWebPreferences(__dirname, "capture-host"),
      autoplayPolicy: "no-user-gesture-required",
    },
  });
  localVideoCaptureHost = host;

  if (isDev) {
    void host.loadURL(
      "https://local.worshipsync.net:3000#/local-video-capture-host",
    );
  } else {
    void host.loadFile(join(__dirname, "../renderer/index.html"), {
      hash: "/local-video-capture-host",
    });
  }

  const recoverHost = () => {
    if (localVideoCaptureHost === host) localVideoCaptureHost = null;
    if (!isAppClosing && mainWindow && !mainWindow.isDestroyed()) {
      setTimeout(createLocalVideoCaptureHost, 1_000);
    }
  };
  host.once("closed", recoverHost);
  host.webContents.once("render-process-gone", () => {
    if (!host.isDestroyed()) host.destroy();
  });
};

const createWindow = () => {
  cancelPendingDisplayRestoration();
  cancelPendingDisplayRestoration = () => undefined;
  isAppClosing = false;
  desktopAuthListenerReady = false;
  const iconPath = getIconPath();
  const savedBounds = windowStateManager.getMainWindowBounds();
  const wasMaximized = windowStateManager.wasMainWindowMaximized();
  const width = savedBounds?.width ?? 1200;
  const height = savedBounds?.height ?? 800;
  const x = savedBounds?.x;
  const y = savedBounds?.y;

  mainWindow = new BrowserWindow({
    width,
    height,
    ...(typeof x === "number" && typeof y === "number" && { x, y }),
    show: false,
    webPreferences: createAppWindowWebPreferences(__dirname, "controller"),
    autoHideMenuBar: !isDev,
    ...(iconPath && { icon: iconPath }),
  });
  bindChatTaskbarLifecycle(mainWindow, chatTaskbarController);

  if (wasMaximized) {
    mainWindow.maximize();
  }
  mainWindow.show();

  setupContextMenu(mainWindow.webContents);

  // The identify glow lives in a separate window, so if the renderer reloads or
  // crashes (no cancel IPC sent, generation counter restarts at 0) clear the
  // glow and reset the floor here so identify keeps working and nothing is left
  // stranded on a display.
  mainWindow.webContents.on("did-start-loading", resetIdentifyState);
  mainWindow.webContents.on("render-process-gone", resetIdentifyState);

  // Load the app
  if (isDev) {
    // In development, load from Vite dev server
    mainWindow.loadURL("https://local.worshipsync.net:3000");
    // Open DevTools in development only
    mainWindow.webContents.openDevTools();
  } else {
    // In production, load from the built files
    // electron-vite outputs renderer to dist-electron/renderer/
    const indexPath = join(__dirname, "../renderer/index.html");

    mainWindow.loadFile(indexPath).catch((err) => {
      console.error("Failed to load index.html:", err);
    });
  }

  // Log errors (only in development)
  if (isDev) {
    mainWindow.webContents.on(
      "did-fail-load",
      (event, errorCode, errorDescription) => {
        console.error("Failed to load:", errorCode, errorDescription);
      },
    );
  }

  // When main window is ready, open projector and monitor windows only if they were previously open
  const controllerWindow = mainWindow;
  mainWindow.webContents.once("did-finish-load", () => {
    if (
      controllerWindow !== mainWindow ||
      controllerWindow.isDestroyed() ||
      isAppClosing
    ) {
      return;
    }
    createLocalVideoCaptureHost();
    cancelPendingDisplayRestoration();
    cancelPendingDisplayRestoration = scheduleOwnedWindowRestoration(
      controllerWindow,
      (owner) => mainWindow === owner && !owner.isDestroyed(),
      () => isAppClosing,
      (owner) => {
        if (mainWindow !== owner || owner.isDestroyed() || isAppClosing) return;
        // Only open windows if they were open when app last closed.
        // Their saved surface rebuilds the route.
        for (const windowKey of windowStateManager.listKeys()) {
          if (mainWindow !== owner || owner.isDestroyed() || isAppClosing) return;
          if (!windowStateManager.wasWindowOpen(windowKey)) continue;
          createWindowForKey(
            windowKey,
            windowStateManager.getState(windowKey).surface,
          );
        }
      },
    );
  });

  // Handle window close - check for upload in progress
  mainWindow.on("close", async (event) => {
    const closingWindow = mainWindow;
    if (!closingWindow || closingWindow.isDestroyed()) return;
    const hasTransferInProgress = isUploadInProgress;
    if (hasTransferInProgress) {
      event.preventDefault();

      const accepted = await appShutdownLifecycle.confirmControllerClose(
        async () => {
          const result = await dialog.showMessageBox(closingWindow, {
            type: "warning",
            title: "Media Transfer in Progress",
            message: "A video download or upload is currently in progress.",
            detail:
              "If you close the app now, the transfer will be cancelled and you may lose progress. Do you want to close anyway?",
            buttons: ["Cancel", "Close Anyway"],
            defaultId: 0,
            cancelId: 0,
          });
          return result.response === 1;
        },
      );
      if (
        !accepted ||
        mainWindow !== closingWindow ||
        closingWindow.isDestroyed()
      ) {
        return;
      }
      isUploadInProgress = false;
    } else {
      appShutdownLifecycle.commitControllerClose();
    }

    if (mainWindow !== closingWindow || closingWindow.isDestroyed()) return;
    windowStateManager.saveMainWindowState(closingWindow);
    // Every display window, including windows opened for display outputs.
    // Leaving one open can keep the process alive and strand the
    // single-instance lock with no controller.
    for (const windowKey of listDisplayWindowKeys()) {
      const win = getDisplayWindow(windowKey) as BrowserWindow | null;
      if (!win) continue;
      if (!win.isDestroyed()) {
        windowStateManager.saveWindowState(windowKey, win);
        win.close();
      }
      setDisplayWindow(windowKey, null);
    }
    mainWindow = null;
    if (hasTransferInProgress && !closingWindow.isDestroyed()) {
      closingWindow.destroy();
    }
  });

  mainWindow.on("closed", () => {
    cancelPendingDisplayRestoration();
    cancelPendingDisplayRestoration = () => undefined;
    desktopAuthListenerReady = false;
    mainWindow = null;
    // Destroy the identify glow so a hidden overlay can't keep the app alive
    // and block "window-all-closed".
    if (pendingIdentifyHide) {
      clearTimeout(pendingIdentifyHide);
      pendingIdentifyHide = null;
    }
    if (identifyOverlay && !identifyOverlay.isDestroyed()) {
      identifyOverlay.destroy();
    }
    identifyOverlay = null;
    destroyLocalVideoCaptureHost();
    appShutdownLifecycle.controllerDidClose();
  });
};

// This method will be called when Electron has finished initialization
app.whenReady().then(() => {
  screen.on("display-added", notifyDisplaysChanged);
  screen.on("display-removed", notifyDisplaysChanged);
  screen.on("display-metrics-changed", notifyDisplaysChanged);
  registerWorshipSyncProtocolClient();
  const initialProtocolUrl = findDesktopAuthProtocolArg(process.argv);
  if (initialProtocolUrl) {
    handleDesktopAuthProtocolUrl(initialProtocolUrl);
  }

  // window.open / middle-click children do not inherit `partition` by default; attach for every
  // renderer webContents (including nested opens) so auth cookies and storage stay consistent.
  app.on("web-contents-created", (_event, contents) => {
    setupSharedSessionWindowOpenHandler(contents, __dirname);
  });

  // Strict CSP for Electron; allowlists for Firebase (Realtime DB + Auth), Cloudinary, Mux, R2, Sentry.
  // Dev: local origins only when unpackaged. Prod: Firebase/Google must be explicit (app may load from file://).
  const cspHeaderValue = buildAppCspHeader(app.isPackaged);
  const appBrowserSession = session.fromPartition(
    WORSHIPSYNC_SESSION_PARTITION,
  );
  localAssetStore = new LocalAssetStore(
    join(app.getPath("userData"), "local-assets"),
  );
  videoDownloadPreferencesStore = new VideoDownloadPreferencesStore(
    join(app.getPath("userData"), "video-download-preferences.json"),
  );
  const videoToolPaths = resolveVideoToolPaths({
    platform: process.platform,
    arch: process.arch,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
  });
  if (videoToolPaths) {
    videoDownloader = new VideoDownloader({
      rootDirectory: join(app.getPath("userData"), "video-downloads"),
      ...videoToolPaths,
    });
    videoDownloader.on("progress", (event) => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send("video-download-progress", event);
      }
    });
  }
  const attachCspHeaders = (targetSession: Electron.Session) => {
    targetSession.webRequest.onHeadersReceived((details, callback) => {
      if (!shouldAttachAppCsp(details, app.isPackaged)) {
        callback({});
        return;
      }
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          "Content-Security-Policy": [cspHeaderValue],
        },
      });
    });
  };
  const attachYouTubeAppIdentity = (targetSession: Electron.Session) => {
    targetSession.webRequest.onBeforeSendHeaders(
      {
        urls: [
          "https://www.youtube.com/embed/*",
          "https://www.youtube-nocookie.com/embed/*",
        ],
      },
      (details, callback) => {
        const requestHeaders = { ...details.requestHeaders };
        Object.keys(requestHeaders).forEach((header) => {
          if (header.toLowerCase() === "referer") delete requestHeaders[header];
        });
        // YouTube requires packaged desktop/mobile clients to identify the app
        // in Referer when an ordinary web origin is unavailable.
        requestHeaders.Referer = "https://com.worshipsync.app";
        callback({ requestHeaders });
      },
    );
  };
  attachCspHeaders(session.defaultSession);
  attachCspHeaders(appBrowserSession);
  attachYouTubeAppIdentity(session.defaultSession);
  attachYouTubeAppIdentity(appBrowserSession);

  // Register protocol handler for media-cache:// to serve files from filesystem
  const cacheDir = join(app.getPath("userData"), "media-cache");

  const getMediaMimeType = (filename: string): string => {
    const ext = filename.split(".").pop()?.toLowerCase();
    switch (ext) {
      case "3g2":
        return "video/3gpp2";
      case "3gp":
        return "video/3gpp";
      case "avi":
        return "video/x-msvideo";
      case "flv":
        return "video/x-flv";
      case "m2ts":
      case "mts":
      case "ts":
        return "video/mp2t";
      case "m4v":
        return "video/x-m4v";
      case "mkv":
        return "video/x-matroska";
      case "mpeg":
      case "mpg":
        return "video/mpeg";
      case "webm":
        return "video/webm";
      case "mov":
        return "video/quicktime";
      case "ogv":
        return "video/ogg";
      case "wmv":
        return "video/x-ms-wmv";
      case "jpg":
      case "jpeg":
        return "image/jpeg";
      case "png":
        return "image/png";
      case "gif":
        return "image/gif";
      case "webp":
        return "image/webp";
      case "svg":
        return "image/svg+xml";
      case "avif":
        return "image/avif";
      case "mp4":
      default:
        return "video/mp4";
    }
  };

  const getMediaCacheFilename = (requestUrl: string): string | null => {
    const url = new URL(requestUrl);
    const pathPart = url.pathname.replace(/^\//, "").replace(/\/$/, "");
    const filename =
      pathPart ||
      url.hostname ||
      requestUrl.match(/media-cache:\/\/\/?([^/?#]+)/)?.[1] ||
      "";
    if (!filename || filename.includes("/") || filename.includes("\\"))
      return null;
    return filename;
  };

  const getRangeHeader = (
    headers: Headers | Record<string, string>,
  ): string | undefined => {
    const h = headers as Headers;
    if (h.get) return h.get("range") ?? h.get("Range") ?? undefined;
    const r = headers as Record<string, string>;
    return r["range"] ?? r["Range"];
  };

  /** Parse Range header (e.g. "bytes=0-1023") to { start, end } (end inclusive). Returns null if invalid. */
  const parseRange = (
    rangeHeader: string,
    fileSize: number,
  ): { start: number; end: number } | null => {
    const match = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/);
    if (!match) return null;
    const [, startStr, endStr] = match;
    const start =
      startStr === ""
        ? fileSize - Math.min(Number(endStr) || 0, fileSize)
        : parseInt(startStr, 10);
    let end = endStr === "" ? fileSize - 1 : parseInt(endStr, 10);
    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start < 0)
      return null;
    end = Math.min(end, fileSize - 1);
    return { start, end };
  };

  const notFound = () => new Response("Not Found", { status: 404 });

  const handleMediaCacheRequest = async (request: GlobalRequest) => {
    try {
      const filename = getMediaCacheFilename(request.url);
      if (!filename) return notFound();

      const filePath = join(cacheDir, filename);
      if (!existsSync(filePath)) return notFound();
      const stat = statSync(filePath);
      if (stat.isDirectory()) return notFound();
      const fileSize = stat.size;

      const contentType =
        mediaCacheManager?.getContentTypeForFile(filename) ||
        getMediaMimeType(filename);
      const rangeHeader = getRangeHeader(
        request.headers as Headers | Record<string, string>,
      );
      const range = rangeHeader ? parseRange(rangeHeader, fileSize) : null;

      const responseHeaders = new Headers();
      responseHeaders.set("Content-Type", contentType);
      responseHeaders.set("Accept-Ranges", "bytes");

      if (range) {
        const { start, end } = range;
        const contentLength = end - start + 1;
        responseHeaders.set(
          "Content-Range",
          `bytes ${start}-${end}/${fileSize}`,
        );
        responseHeaders.set("Content-Length", String(contentLength));
        const nodeStream = createReadStream(filePath, { start, end });
        const webStream = Readable.toWeb(nodeStream) as ReadableStream;
        return new Response(webStream, {
          status: 206,
          statusText: "Partial Content",
          headers: responseHeaders,
        });
      }

      const localFileUrl = pathToFileURL(filePath).toString();
      const fetchResponse = await net.fetch(localFileUrl);
      const fullHeaders = new Headers(fetchResponse.headers);
      fullHeaders.set("Content-Type", contentType);
      fullHeaders.set("Accept-Ranges", "bytes");

      return new Response(fetchResponse.body, {
        status: 200,
        statusText: "OK",
        headers: fullHeaders,
      });
    } catch (err) {
      console.error("Protocol error:", err);
      return new Response("Internal Server Error", { status: 500 });
    }
  };

  const registerMediaCacheProtocol = async (
    targetSession: Electron.Session,
  ) => {
    const protocolHandler = targetSession.protocol;
    try {
      if (protocolHandler.isProtocolHandled("media-cache")) {
        protocolHandler.unhandle("media-cache");
      }
    } catch (error) {
      console.warn("Could not reset media-cache protocol handler:", error);
    }
    protocolHandler.handle("media-cache", handleMediaCacheRequest);
  };

  void registerMediaCacheProtocol(session.defaultSession);
  void registerMediaCacheProtocol(appBrowserSession);

  const handleLocalAssetRequest = async (request: GlobalRequest) => {
    let fileHandle: FileHandle | undefined;
    try {
      const corsHeaders = buildLocalAssetCorsHeaders(
        request.headers.get("origin"),
        app.isPackaged,
      );
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: corsHeaders });
      }
      const requestUrl = new URL(request.url);
      if (requestUrl.hostname !== "asset") return notFound();
      const encodedAssetId = requestUrl.pathname.replace(/^\//, "");
      if (!encodedAssetId || encodedAssetId.includes("/")) return notFound();
      const assetId = decodeURIComponent(encodedAssetId);
      const resolved = await localAssetStore.openForRead(assetId);
      if (!resolved) return notFound();
      fileHandle = resolved.handle;
      if (requestUrl.searchParams.get("v") !== resolved.descriptor.contentHash) {
        await fileHandle.close();
        fileHandle = undefined;
        return notFound();
      }

      const fileSize = resolved.descriptor.size;
      const rangeHeader = getRangeHeader(
        request.headers as Headers | Record<string, string>,
      );
      const range = rangeHeader ? parseRange(rangeHeader, fileSize) : null;
      const responseHeaders = new Headers({
        ...corsHeaders,
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
        "Content-Type": resolved.descriptor.contentType,
      });

      if (rangeHeader && !range) {
        responseHeaders.set("Content-Range", `bytes */${fileSize}`);
        await fileHandle.close();
        fileHandle = undefined;
        return new Response(null, { status: 416, headers: responseHeaders });
      }

      const start = range?.start ?? 0;
      const end = range?.end ?? fileSize - 1;
      responseHeaders.set("Content-Length", String(end - start + 1));
      if (range) {
        responseHeaders.set(
          "Content-Range",
          `bytes ${start}-${end}/${fileSize}`,
        );
      }
      const nodeStream = fileHandle.createReadStream({ start, end, autoClose: true });
      fileHandle = undefined;
      const webStream = Readable.toWeb(nodeStream) as ReadableStream;
      return new Response(webStream, {
        status: range ? 206 : 200,
        statusText: range ? "Partial Content" : "OK",
        headers: responseHeaders,
      });
    } catch (error) {
      await fileHandle?.close().catch(() => undefined);
      console.error("Local asset protocol error:", error);
      return new Response("Internal Server Error", { status: 500 });
    }
  };

  const registerLocalAssetProtocol = async (
    targetSession: Electron.Session,
  ) => {
    const protocolHandler = targetSession.protocol;
    try {
      if (protocolHandler.isProtocolHandled("worshipsync-media")) {
        protocolHandler.unhandle("worshipsync-media");
      }
    } catch (error) {
      console.warn("Could not reset local asset protocol handler:", error);
    }
    protocolHandler.handle("worshipsync-media", handleLocalAssetRequest);
  };

  void registerLocalAssetProtocol(session.defaultSession);
  void registerLocalAssetProtocol(appBrowserSession);

  windowStateManager = new WindowStateManager();
  mediaCacheManager = new MediaCacheManager();

  // `autoHideMenuBar` only affects Windows/Linux (in-window menu). On macOS the menu lives in
  // the system menu bar and Electron still installs a default app menu unless we clear it.
  if (!isDev && process.platform === "darwin") {
    Menu.setApplicationMenu(null);
  }

  createWindow();

  // Configure auto-updater and check before boot (only in production, non-mac or mac+env)
  // Per electron-builder docs: https://www.electron.build/auto-update
  if (useElectronAutoUpdaterInMain()) {
    // Silent background updates: auto-download and install on quit
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;

    app.whenReady().then(() => {
      // Initial check
      autoUpdater.checkForUpdates().catch((error) => {
        console.error("[Auto-Updater] Error checking for updates:", error);
      });

      // Hourly checks
      setInterval(
        () => {
          autoUpdater.checkForUpdates().catch((error) => {
            console.error(
              "[Auto-Updater] Error during scheduled check:",
              error,
            );
          });
        },
        60 * 60 * 1000,
      );
    });

    // Forward to renderer for About modal UI (only when remote is actually newer)
    autoUpdater.on("update-available", (info) => {
      const current = app.getVersion();
      if (!isNewerVersion(info.version, current)) {
        return;
      }

      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("update-available", {
          version: info.version,
          releaseDate: (info as { releaseDate?: string }).releaseDate,
        });
      }
    });

    autoUpdater.on("update-not-available", () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("update-not-available");
      }
    });

    autoUpdater.on("update-downloaded", (info) => {
      console.log(
        "[Auto-Updater] Update downloaded, will install on app quit",
        info.version,
      );
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("update-downloaded", {
          version: info.version,
        });
      }
    });

    autoUpdater.on(
      "download-progress",
      (progress: { percent: number; transferred: number; total: number }) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("update-download-progress", {
            percent: progress.percent,
            transferred: progress.transferred,
            total: progress.total,
          });
        }
      },
    );

    autoUpdater.on("error", (error) => {
      console.error("[Auto-Updater] Error:", error);
      const msg = (error as Error).message;
      if (!shouldForwardUpdaterErrorToRenderer(msg)) {
        return;
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("update-error", {
          message: msg,
        });
      }
    });
  }

  app.on("activate", () => {
    // On macOS, re-create window when dock icon is clicked
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

// Quit when all windows are closed, except on macOS
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

// IPC handlers for Electron-specific functionality
ipcMain.handle("get-app-version", () => {
  return app.getVersion();
});

ipcMain.handle("get-platform", () => {
  return process.platform;
});

ipcMain.handle("is-electron", () => {
  return true;
});

ipcMain.handle("is-dev", () => {
  return isDev;
});

ipcMain.handle("get-prepared-video-metrics", (event) => {
  assertMediaCacheIpcSender(event.sender);
  const snapshot = latestPreparedVideoMetrics ?? createUnavailablePreparedVideoMetrics(
    "metric_unsupported",
    "Open Video readiness to start process monitoring",
  );
  return getPreparedVideoMetricsForRenderer(snapshot, event.sender.getOSProcessId());
});

ipcMain.handle("get-resource-governor-policy", (event) => {
  assertMediaCacheIpcSender(event.sender);
  return resourceGovernorState.policy;
});

ipcMain.handle("subscribe-prepared-video-metrics", (event) => {
  assertMediaCacheIpcSender(event.sender);
  const sender = event.sender;
  const runtimeAlreadyRunning = Boolean(preparedVideoMetricsRuntimeUnsubscribe);
  preparedVideoMetricSubscribers.set(sender.id, sender);
  registerPreparedVideoMetricSender(sender);
  if (runtimeAlreadyRunning && latestPreparedVideoMetrics && !sender.isDestroyed()) {
    sender.send("prepared-video-metrics", getPreparedVideoMetricsForRenderer(latestPreparedVideoMetrics, sender.getOSProcessId()));
  }
  return true;
});

ipcMain.handle("unsubscribe-prepared-video-metrics", (event) => {
  assertMediaCacheIpcSender(event.sender);
  preparedVideoMetricSubscribers.delete(event.sender.id);
  releasePreparedVideoMetricSenderIfUnused(event.sender);
  return true;
});

ipcMain.handle("subscribe-resource-governor-policy", (event) => {
  assertMediaCacheIpcSender(event.sender);
  const sender = event.sender;
  ensurePreparedVideoMetricsRuntime();
  registerResourceGovernorSubscriber(
    resourceGovernorSubscribers,
    sender,
    resourceGovernorState.policy,
  );
  registerPreparedVideoMetricSender(sender);
  return true;
});

ipcMain.handle("unsubscribe-resource-governor-policy", (event) => {
  assertMediaCacheIpcSender(event.sender);
  resourceGovernorSubscribers.delete(event.sender.id);
  releasePreparedVideoMetricSenderIfUnused(event.sender);
  return true;
});

ipcMain.handle(
  "open-external-url",
  async (
    _event,
    targetUrl: string,
    options?: { allowArbitraryHttps?: boolean },
  ) => {
    assertAllowedOpenExternalUrl(targetUrl, {
      isDev,
      allowArbitraryHttps: options?.allowArbitraryHttps,
    });
    await shell.openExternal(targetUrl);
    return true;
  },
);

ipcMain.handle("desktop-auth-listener-ready", () => {
  desktopAuthListenerReady = true;
  if (
    pendingDesktopAuthCallback &&
    mainWindow &&
    !mainWindow.isDestroyed() &&
    !mainWindow.webContents.isDestroyed()
  ) {
    mainWindow.webContents.send(
      DESKTOP_AUTH_CALLBACK_CHANNEL,
      pendingDesktopAuthCallback,
    );
    pendingDesktopAuthCallback = null;
  }
  return true;
});

// Auto-updater IPC (only functional in production builds)
ipcMain.handle("check-for-updates", async () => {
  if (isDev) {
    return {
      available: false,
      message: "Updates are disabled in development.",
    };
  }
  if (!useElectronAutoUpdaterInMain()) {
    return {
      available: false,
      message:
        "Use Download latest version to install the current release from GitHub.",
    };
  }
  try {
    const result = await autoUpdater.checkForUpdates();
    const updateInfo = result?.updateInfo;
    const current = app.getVersion();
    const available =
      !!updateInfo?.version && isNewerVersion(updateInfo.version, current);
    return { available, updateInfo: available ? updateInfo : undefined };
  } catch (err) {
    return { available: false, error: (err as Error).message };
  }
});

ipcMain.handle("get-desktop-update-capabilities", () => {
  const autoUpdate = useElectronAutoUpdaterInMain();
  const manualReleaseDownload =
    !isDev &&
    process.platform === "darwin" &&
    process.env.WORSHIPSYNC_MAC_USE_AUTO_UPDATE !== "1";
  return { autoUpdate, manualReleaseDownload };
});

ipcMain.handle("open-desktop-release-download", async () => {
  if (isDev) {
    return { ok: false as const, error: "disabled_in_dev" as const };
  }
  try {
    const response = await net.fetch(DESKTOP_RELEASE_API_URL, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "WorshipSync-Desktop",
      },
    });
    if (!response.ok) {
      await shell.openExternal(DESKTOP_RELEASE_PAGE_URL);
      return { ok: true as const };
    }
    const data = (await response.json()) as {
      assets?: Array<{ name: string; browser_download_url: string }>;
    };
    const assets = data.assets ?? [];
    const pickUrl = (): string | undefined => {
      if (process.platform === "darwin") {
        return (
          assets.find((a) => a.name.toLowerCase().endsWith(".dmg"))
            ?.browser_download_url ||
          assets.find((a) => a.name.toLowerCase().endsWith(".zip"))
            ?.browser_download_url
        );
      }
      if (process.platform === "win32") {
        return assets.find((a) => a.name.toLowerCase().endsWith(".exe"))
          ?.browser_download_url;
      }
      return (
        assets.find((a) => a.name.endsWith(".AppImage"))
          ?.browser_download_url ||
        assets.find((a) => a.name.endsWith(".deb"))?.browser_download_url
      );
    };
    const targetUrl = pickUrl() ?? DESKTOP_RELEASE_PAGE_URL;
    await shell.openExternal(targetUrl);
    return { ok: true as const };
  } catch (err) {
    console.error("[Desktop] open-desktop-release-download:", err);
    try {
      await shell.openExternal(DESKTOP_RELEASE_PAGE_URL);
      return { ok: true as const };
    } catch {
      return { ok: false as const, error: (err as Error).message };
    }
  }
});

ipcMain.handle(
  "quit-and-install",
  async (): Promise<
    | { ok: true }
    | { ok: false; reason: "dev" | "manual_update_channel"; error?: string }
  > => {
    if (isDev) {
      return { ok: false, reason: "dev" };
    }
    if (!useElectronAutoUpdaterInMain()) {
      return { ok: false, reason: "manual_update_channel" };
    }
    try {
      type DownloadHelper = {
        downloadedFileInfo: unknown;
        file: string | null;
      } | null;
      const helper = (
        autoUpdater as unknown as { downloadedUpdateHelper?: DownloadHelper }
      ).downloadedUpdateHelper;
      const ready =
        helper != null &&
        helper.downloadedFileInfo != null &&
        helper.file != null;
      if (!ready) {
        const checkResult = await autoUpdater.checkForUpdates();
        if (checkResult?.downloadPromise) {
          await checkResult.downloadPromise;
        }
      }
    } catch (err) {
      console.error("[Auto-Updater] quit-and-install prepare failed:", err);
      return {
        ok: false,
        reason: "manual_update_channel",
        error: (err as Error).message,
      };
    }

    return await new Promise((resolve) => {
      setImmediate(() => {
        try {
          autoUpdater.quitAndInstall(false, true);
          resolve({ ok: true as const });
        } catch (err) {
          console.error("[Auto-Updater] quitAndInstall failed:", err);
          resolve({
            ok: false as const,
            reason: "manual_update_channel" as const,
            error: (err as Error).message,
          });
        }
      });
    });
  },
);

// Generic window creation helper
const createWindowByType = async (
  windowType: WindowType,
  surface?: string,
): Promise<boolean> => {
  if (!createWindowForKey(windowType, surface)) return false;
  const window = getWindowByType(windowType);
  if (!window || window.isDestroyed()) return false;
  const readiness = await waitForDisplayWindowReadiness(windowType, window);
  return readiness === "ready" && !isAppClosing;
};

// Generic window management functions
const closeWindowByType = (windowType: WindowType): boolean => {
  return requestDisplayWindowClose(windowType);
};

const toggleFullscreen = (window: BrowserWindow | null): boolean => {
  if (window && !window.isDestroyed()) {
    const isFullScreen = window.isFullScreen();
    window.setFullScreen(!isFullScreen);
    return !isFullScreen;
  }
  return false;
};

// Generic IPC handlers
ipcMain.handle(
  "open-window",
  async (_event, windowType: WindowType, surface?: string) => {
    return await createWindowByType(windowType, surface);
  },
);

ipcMain.handle("close-window", (_event, windowType: WindowType) => {
  return closeWindowByType(windowType);
});

ipcMain.handle("focus-window", (_event, windowType: WindowType) => {
  const window = getWindowByType(windowType);
  return focusDisplayWindow(windowType, window);
});

ipcMain.handle("toggle-window-fullscreen", (_event, windowType: WindowType) => {
  const window = getWindowByType(windowType);
  return toggleFullscreen(window);
});

ipcMain.handle("get-displays", () => {
  const displays = screen.getAllDisplays();
  return displays.map((display) => ({
    id: display.id,
    bounds: display.bounds,
    workArea: display.workArea,
    scaleFactor: display.scaleFactor,
    rotation: display.rotation,
    internal: display.internal,
    label: display.label,
  }));
});

const DESKTOP_CAPTURE_THUMBNAIL_SIZE = { width: 320, height: 180 };

/**
 * Lists sources for the controller picker and for restoring saved shares in
 * trusted outputs and the hidden capture host. Only the picker contexts may
 * request thumbnails; restore requests need source ids and names only.
 */
const assertDesktopCaptureIpcSender = (
  sender: WebContents,
  withThumbnails: boolean,
): void => {
  const displayWindows = listDisplayWindowKeys().map(
    (windowKey) => getDisplayWindow(windowKey) as BrowserWindow | null,
  );
  if (
    isTrustedDesktopCaptureIpcSender(
      sender,
      mainWindow,
      localVideoCaptureHost,
      displayWindows,
      withThumbnails,
    )
  ) {
    return;
  }
  throw new Error(
    withThumbnails
      ? "Capture thumbnails are only available to the controller or capture host window."
      : "This action is only available from a trusted WorshipSync window.",
  );
};

ipcMain.handle(
  "get-desktop-capture-sources",
  async (event, options?: { withThumbnails?: boolean }) => {
    const withThumbnails = options?.withThumbnails === true;
    assertDesktopCaptureIpcSender(event.sender, withThumbnails);
    const sources = await desktopCapturer.getSources({
      types: ["screen", "window"],
      fetchWindowIcons: false,
      thumbnailSize: withThumbnails
        ? DESKTOP_CAPTURE_THUMBNAIL_SIZE
        : { width: 0, height: 0 },
    });
    return sources.map((source) => ({
      id: source.id,
      name: source.name,
      ...(withThumbnails && !source.thumbnail.isEmpty()
        ? { thumbnailDataUrl: source.thumbnail.toDataURL() }
        : {}),
    }));
  },
);

// --- Display "identify" glow ---------------------------------------------
// A single reusable click-through overlay that we reposition to whichever
// display the operator is hovering in the menu, so they can tell which
// physical screen a label refers to without opening a window onto it.
let identifyOverlay: BrowserWindow | null = null;
// Debounce hiding so moving between adjacent display rows (leave -> enter)
// repositions the glow instead of flickering it off and back on.
let pendingIdentifyHide: NodeJS.Timeout | null = null;
const IDENTIFY_HIDE_DEBOUNCE_MS = 120;
// Generation floor: identify "show" requests carry the renderer's menu-session
// generation. When a menu closes we bump this floor; any in-flight show from the
// closed session is stale (generation < floor) and ignored, so a late IPC can't
// resurrect the glow over live output. Reset to 0 when the renderer reloads.
let validIdentifyGeneration = 0;

const IDENTIFY_GLOW_HTML = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
  html,body{margin:0;height:100%;width:100%;overflow:hidden;background:transparent;}
  .glow{position:fixed;inset:0;box-shadow:inset 0 0 0 6px rgba(59,130,246,0.95),
    inset 0 0 24px 4px rgba(59,130,246,0.4);
    animation:pulse 1.4s ease-in-out infinite;}
  @keyframes pulse{0%,100%{opacity:1;}50%{opacity:0.55;}}
</style></head><body><div class="glow"></div></body></html>`;

const getIdentifyOverlay = (): BrowserWindow => {
  if (identifyOverlay && !identifyOverlay.isDestroyed()) return identifyOverlay;
  identifyOverlay = new BrowserWindow({
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    show: false,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    webPreferences: {
      sandbox: true,
      backgroundThrottling: getBackgroundThrottlingForRole("incidental-popup"),
    },
  });
  identifyOverlay.setIgnoreMouseEvents(true);
  // Float above fullscreen projector/monitor output so the glow is visible
  // even while a display window is live.
  identifyOverlay.setAlwaysOnTop(true, "screen-saver");
  identifyOverlay.setVisibleOnAllWorkspaces(true);
  void identifyOverlay.loadURL(
    `data:text/html;charset=utf-8,${encodeURIComponent(IDENTIFY_GLOW_HTML)}`,
  );
  identifyOverlay.on("closed", () => {
    identifyOverlay = null;
  });
  return identifyOverlay;
};

const hideIdentifyOverlayNow = (): void => {
  if (pendingIdentifyHide) {
    clearTimeout(pendingIdentifyHide);
    pendingIdentifyHide = null;
  }
  if (identifyOverlay && !identifyOverlay.isDestroyed()) {
    identifyOverlay.hide();
  }
};

// Called when the renderer (re)loads: its generation counter restarts at 0, so
// drop the floor back in step and clear any glow left over from the old page.
const resetIdentifyState = (): void => {
  validIdentifyGeneration = 0;
  hideIdentifyOverlayNow();
};

const showIdentifyGlow = (
  display: Electron.Display,
  generation: number,
): boolean => {
  // Ignore stale shows from a menu session that has since been cancelled.
  if (generation < validIdentifyGeneration) return false;
  if (pendingIdentifyHide) {
    clearTimeout(pendingIdentifyHide);
    pendingIdentifyHide = null;
  }
  const overlay = getIdentifyOverlay();
  overlay.setBounds(display.bounds);
  overlay.setAlwaysOnTop(true, "screen-saver");
  overlay.showInactive(); // never steal focus from the menu or live output
  return true;
};

ipcMain.handle(
  "identify-display",
  (_event, displayId: number, generation: number) => {
    const target = screen.getAllDisplays().find((d) => d.id === displayId);
    if (!target) return false;
    return showIdentifyGlow(target, generation);
  },
);

// Glow the display that "Last Used Display" would actually open onto, using the
// same resolution (id -> saved bounds -> index fallback) as opening a window.
ipcMain.handle(
  "identify-display-for-window",
  (_event, windowType: WindowType, generation: number) => {
    const target = windowStateManager.getDisplayForWindow(windowType);
    if (!target) return false;
    return showIdentifyGlow(target, generation);
  },
);

// Soft hide (row leave): debounced so moving to an adjacent row repositions the
// glow instead of flickering it off and back on.
ipcMain.handle("hide-identify-display", () => {
  if (pendingIdentifyHide) clearTimeout(pendingIdentifyHide);
  pendingIdentifyHide = setTimeout(() => {
    pendingIdentifyHide = null;
    if (identifyOverlay && !identifyOverlay.isDestroyed()) {
      identifyOverlay.hide();
    }
  }, IDENTIFY_HIDE_DEBOUNCE_MS);
  return true;
});

// Hard cancel (menu close / unmount): hide immediately and raise the generation
// floor so any in-flight show from the closed session is rejected.
ipcMain.handle("cancel-identify-display", (_event, generation: number) => {
  validIdentifyGeneration = Math.max(validIdentifyGeneration, generation);
  hideIdentifyOverlayNow();
  return true;
});

// Helper function to get window by type (uses generic display window store)
const getWindowByType = (windowType: WindowType): BrowserWindow | null => {
  return getDisplayWindow(windowType) as BrowserWindow | null;
};

/** Keys of every display window currently open, including output windows. */
const getOpenDisplayWindowKeys = (): string[] => listDisplayWindowKeys();

ipcMain.handle("refresh-display-windows", () => {
  let reloaded = 0;
  for (const windowType of getOpenDisplayWindowKeys()) {
    const win = getWindowByType(windowType);
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) continue;
    const loadAttemptId = beginDisplayWindowLoad(windowType, win);
    if (loadAttemptId === null) continue;
    notifyWindowStateChanged();
    try {
      win.webContents.reload();
      reloaded++;
    } catch (error) {
      markDisplayWindowFailed(
        windowType,
        win,
        error instanceof Error ? error.message : "The display could not reload.",
        loadAttemptId,
      );
      notifyWindowStateChanged();
    }
  }
  return reloaded;
});

const moveWindowToDisplay = async (
  window: BrowserWindow | null,
  windowType: WindowType,
  displayId: number,
): Promise<WindowPlacementResult> => {
  if (isAppClosing) return "shutting-down";
  const result = await placeWindowOnDisplay(
    window,
    displayId,
    getDisplayById,
    getActualDisplayId,
    (candidate) => getWindowByType(windowType) === candidate,
    (selectedDisplayId) => {
      windowStateManager.setDisplayPreference(windowType, selectedDisplayId);
    },
  );
  if (result === "placed" && window) {
    displayWindowPlacementTracker.recordPlacedDisplay(window, displayId);
  }
  if (result === "placed" && window && !window.isDestroyed()) {
    windowStateManager.saveWindowState(windowType, window);
    notifyWindowStateChanged();
  }
  return result;
};

const windowPlacementRequests = createWindowPlacementRequestGuard();

// Generic IPC handlers
ipcMain.handle(
  "move-window-to-display",
  async (_event, windowType: WindowType, displayId: number) => {
    const requestGeneration = windowPlacementRequests.begin(windowType);
    const window = getWindowByType(windowType);
    const result = await moveWindowToDisplay(window, windowType, displayId);
    return windowPlacementRequests.isCurrent(windowType, requestGeneration)
      ? result
      : "superseded";
  },
);

ipcMain.handle(
  "open-window-on-display",
  async (
    _event,
    windowType: WindowType,
    displayId: number,
    surface?: string,
  ): Promise<WindowPlacementResult> => {
    if (isAppClosing) return "shutting-down";
    const requestGeneration = windowPlacementRequests.begin(windowType);
    const isCurrentRequest = () =>
      windowPlacementRequests.isCurrent(windowType, requestGeneration);
    const targetDisplay = getDisplayById(displayId);
    if (!targetDisplay) return "display-unavailable";

    let window = getWindowByType(windowType);
    let lifecycle = getDisplayWindowStatus(windowType);
    if (window && !window.isDestroyed() && lifecycle?.status === "loading") {
      const readiness = await waitForDisplayWindowReadiness(windowType, window);
      if (!isCurrentRequest()) return "superseded";
      if (readiness === "closed") return "window-not-open";
      lifecycle = getDisplayWindowStatus(windowType);
    }

    if (window && !window.isDestroyed() && lifecycle?.status === "failed" &&
      !shouldRebuildWindowForSurface(
        windowStateManager.getState(windowType).surface,
        surface,
      )) {
      const recoveryAction = getFailedWindowRecoveryAction(
        displayId,
        getActualDisplayId(window),
        Boolean(getDisplayById(displayId)),
      );
      if (recoveryAction === "unavailable") return "display-unavailable";
      if (recoveryAction === "move") {
        const placement = await moveWindowToDisplay(window, windowType, displayId);
        if (!isCurrentRequest()) return "superseded";
        if (placement !== "placed") return placement;
      }
    }

    if (
      window &&
      !window.isDestroyed() &&
      lifecycle?.status === "ready" &&
      !shouldRebuildWindowForSurface(
        windowStateManager.getState(windowType).surface,
        surface,
      )
    ) {
      const result = await moveWindowToDisplay(window, windowType, displayId);
      if (!isCurrentRequest()) return "superseded";
      if (result === "placed") await focusDisplayWindow(windowType, window);
      return result;
    }

    if (!isCurrentRequest()) return "superseded";
    if (!getDisplayById(displayId)) return "display-unavailable";
    if (!createWindowForKey(windowType, surface, targetDisplay)) {
      return isAppClosing ? "shutting-down" : "window-load-failed";
    }
    window = getWindowByType(windowType);
    if (!window || window.isDestroyed()) return "window-not-open";
    const readiness = await waitForDisplayWindowReadiness(windowType, window);
    if (!isCurrentRequest()) return "superseded";
    if (readiness !== "ready") {
      const failedState = getDisplayWindowStatus(windowType);
      if (
        readiness === "failed" &&
        (failedState?.error === "The selected display is no longer available." ||
          failedState?.error === "The display could not enter fullscreen.")
      ) {
        clearDisplayWindowIfMatches(windowType, window);
        if (!window.isDestroyed()) window.destroy();
        notifyWindowStateChanged();
        return getDisplayById(displayId)
          ? "placement-failed"
          : "display-unavailable";
      }
      return readiness === "closed" ? "window-not-open" : "window-load-failed";
    }

    if (!isCurrentRequest()) return "superseded";
    if (isAppClosing) return "shutting-down";
    if (!getDisplayById(displayId)) {
      clearDisplayWindowIfMatches(windowType, window);
      if (!window.isDestroyed()) window.destroy();
      notifyWindowStateChanged();
      return "display-unavailable";
    }
    if (getWindowByType(windowType) !== window) return "superseded";
    if (getActualDisplayId(window) !== displayId) {
      clearDisplayWindowIfMatches(windowType, window);
      if (!window.isDestroyed()) window.destroy();
      notifyWindowStateChanged();
      return "placement-failed";
    }

    if (!windowStateManager.setDisplayPreference(windowType, displayId)) {
      clearDisplayWindowIfMatches(windowType, window);
      if (!window.isDestroyed()) window.destroy();
      notifyWindowStateChanged();
      return "display-unavailable";
    }
    windowStateManager.saveWindowState(windowType, window);
    notifyWindowStateChanged();
    return "placed";
  },
);

ipcMain.handle(
  "set-display-preference",
  (_event, windowType: WindowType, displayId: number) => {
    if (isAppClosing) return false;
    return windowStateManager.setDisplayPreference(windowType, displayId);
  },
);

ipcMain.handle(
  "set-window-always-on-top",
  (event, windowType: WindowType, enabled: boolean) => {
    assertControllerIpcSender(event.sender);
    if (
      isAppClosing ||
      typeof windowType !== "string" ||
      !windowType ||
      typeof enabled !== "boolean"
    ) {
      return false;
    }
    windowStateManager.setAlwaysOnTopPreference(windowType, enabled);
    const window = getWindowByType(windowType);
    if (window && !window.isDestroyed()) {
      applyAlwaysOnTopPolicy(window, getAlwaysOnTopForWindow(windowType));
    }
    notifyWindowStateChanged();
    return true;
  },
);

/**
 * State for every display window the renderer might show a control for.
 *
 * Keyed by window key rather than the original three, so a control exists for
 * each display output. Windows that have never been opened report defaults
 * instead of being absent, which keeps the renderer free of null checks.
 */
ipcMain.handle("get-window-states", (_event, windowKeys?: string[]) => {
  const keys = new Set<string>([
    ...BUILT_IN_WINDOW_KEYS,
    ...windowStateManager.listKeys(),
    ...listDisplayWindowKeys(),
    ...(Array.isArray(windowKeys) ? windowKeys : []),
  ]);
  const displays: Record<string, unknown> = {};
  for (const key of keys) {
    const window = getWindowByType(key);
    const state = getDisplayWindowStatus(key);
    displays[key] = {
      ...windowStateManager.getState(key),
      ...(window && !window.isDestroyed()
        ? { actualDisplayId: getActualDisplayId(window) }
        : {}),
      ...(state
        ? {
            status: state.status,
            mainFrameLoaded: state.mainFrameLoaded,
            ...(state.error ? { error: state.error } : {}),
          }
        : {}),
      isOpen:
        Boolean(window && !window.isDestroyed()) && state?.status !== "failed",
    };
  }
  return { displays };
});

ipcMain.handle("import-local-asset", async (event, input: LocalAssetImport) => {
  assertControllerIpcSender(event.sender);
  if (!localAssetStore) throw new Error("Local asset storage is not ready.");
  const descriptor = await localAssetStore.importFile(input);
  return {
    ...descriptor,
    url: buildLocalAssetProtocolUrl(descriptor),
  };
});

ipcMain.handle(
  "import-local-asset-bytes",
  async (
    event,
    input: LocalAssetMetadata & { data: ArrayBuffer },
  ) => {
    assertControllerIpcSender(event.sender);
    if (!localAssetStore) throw new Error("Local asset storage is not ready.");
    if (!(input.data instanceof ArrayBuffer)) {
      throw new Error("The local asset bytes are invalid.");
    }
    const { data, ...metadata } = input;
    const descriptor = await localAssetStore.importBytes(
      metadata,
      new Uint8Array(data),
    );
    return {
      ...descriptor,
      url: buildLocalAssetProtocolUrl(descriptor),
    };
  },
);

ipcMain.handle("get-local-asset", async (_event, assetId: string) => {
  if (!localAssetStore) return undefined;
  const descriptor = await localAssetStore.get(assetId);
  return descriptor
    ? { ...descriptor, url: buildLocalAssetProtocolUrl(descriptor) }
    : undefined;
});

ipcMain.handle("delete-local-asset", async (event, assetId: string) => {
  assertControllerIpcSender(event.sender);
  if (!localAssetStore) return false;
  return localAssetStore.delete(assetId);
});

registerMediaRevealIpc({
  ipcMain,
  assertControllerSender: assertControllerIpcSender,
  getLocalAssetStore: () => localAssetStore ?? null,
  getMediaCacheManager: () => mediaCacheManager ?? null,
  showItemInFolder: (path) => shell.showItemInFolder(path),
});

// Media cache IPC handlers
ipcMain.handle("download-media", async (_event, url: string) => {
  if (!mediaCacheManager) {
    return null;
  }
  try {
    return await mediaCacheManager.downloadMedia(url);
  } catch (error) {
    console.error("Error downloading video:", error);
    return null;
  }
});

ipcMain.handle("ensure-media-cached", async (event, videoUrls: string[]) => {
  assertMediaCacheIpcSender(event.sender);
  if (!Array.isArray(videoUrls)) {
    throw new Error("Media cache URLs must be provided as an array");
  }
  if (videoUrls.length > MEDIA_CACHE_MAX_URLS_PER_REQUEST) {
    throw new Error(
      `Media cache requests are limited to ${MEDIA_CACHE_MAX_URLS_PER_REQUEST} URLs`,
    );
  }
  if (!mediaCacheManager) {
    return {
      requested: 0,
      cacheable: 0,
      downloaded: 0,
      failed: 0,
      cacheMap: {},
    };
  }
  try {
    return await mediaCacheManager.ensureMediaCached(videoUrls);
  } catch (error) {
    console.error("Error ensuring media cache:", error);
    return {
      requested: videoUrls.length,
      cacheable: 0,
      downloaded: 0,
      failed: videoUrls.length,
      cacheMap: mediaCacheManager.getMediaCacheMap(),
    };
  }
});

ipcMain.handle("get-media-cache-map", () => {
  if (!mediaCacheManager) return {};
  return mediaCacheManager.getMediaCacheMap();
});

ipcMain.handle("get-prepared-video-sources", () => {
  if (!isDev || !mediaCacheManager) return [];
  return mediaCacheManager.getMediaCacheEntries();
});

ipcMain.handle("get-local-media-path", (_event, url: string) => {
  if (!mediaCacheManager) {
    return null;
  }
  const localPath = mediaCacheManager.getLocalPath(url);
  if (!localPath) {
    return null;
  }

  // If it's already a URL (http:// or https://), return as-is
  if (localPath.startsWith("http://") || localPath.startsWith("https://")) {
    return localPath;
  }

  // Convert file path to media-cache:// protocol URL
  // Extract just the filename from the path
  const filename = localPath.split(/[/\\]/).pop();
  if (filename) {
    return `media-cache://${filename}`;
  }

  return null;
});

ipcMain.handle("cleanup-unused-media", async (_event, usedUrls: string[]) => {
  if (!mediaCacheManager) {
    return;
  }
  try {
    // Normalize URLs to cache keys for consistent matching
    const normalizedUrls = new Set<string>();
    for (const url of usedUrls) {
      const cacheKey = mediaCacheManager.getCacheKey(url);
      if (cacheKey) normalizedUrls.add(cacheKey);
    }
    await mediaCacheManager.cleanupUnusedMedia(normalizedUrls);
  } catch (error) {
    console.error("Error cleaning up videos:", error);
  }
});

ipcMain.handle("sync-media-cache", async (_event, videoUrls: string[]) => {
  if (!mediaCacheManager) {
    return { downloaded: 0, cleaned: 0 };
  }
  try {
    // Normalize URLs to cache keys so cleanup matches the same keys used by downloadMedia
    const usedUrls = new Set<string>();
    for (const url of videoUrls) {
      const cacheKey = mediaCacheManager.getCacheKey(url);
      if (cacheKey) usedUrls.add(cacheKey);
    }
    let downloaded = 0;

    // Download all videos
    for (const url of videoUrls) {
      const localPath = mediaCacheManager.getLocalPath(url);
      if (!localPath) {
        try {
          const downloadedPath = await mediaCacheManager.downloadMedia(url);
          if (downloadedPath) {
            downloaded++;
          }
          // If downloadMedia returns null (e.g., 404), it's handled gracefully
        } catch (error) {
          // Log but continue - some videos might not be downloadable
          console.warn(`Could not download video ${url}:`, error);
        }
      }
    }

    // Clean up unused videos
    const beforeCleanup = mediaCacheManager.getAllCachedUrls().length;
    await mediaCacheManager.cleanupUnusedMedia(usedUrls);
    const afterCleanup = mediaCacheManager.getAllCachedUrls().length;
    const cleaned = beforeCleanup - afterCleanup;

    return { downloaded, cleaned };
  } catch (error) {
    console.error("Error syncing video cache:", error);
    return { downloaded: 0, cleaned: 0 };
  }
});

// Route persistence IPC handlers
const getRouteFilePath = (): string => {
  return join(app.getPath("userData"), "last-route.json");
};

ipcMain.handle("save-last-route", (event, route: string) => {
  if (!isTrustedControllerIpcSender(event.sender, mainWindow)) return false;
  try {
    const routeFilePath = getRouteFilePath();
    writeFileSync(routeFilePath, JSON.stringify({ route }, null, 2), "utf-8");
    return true;
  } catch (error) {
    console.error("Error saving last route:", error);
    return false;
  }
});

ipcMain.handle("get-last-route", (event) => {
  if (!isTrustedControllerIpcSender(event.sender, mainWindow)) return null;
  try {
    const routeFilePath = getRouteFilePath();
    if (existsSync(routeFilePath)) {
      const data = readFileSync(routeFilePath, "utf-8");
      const parsed = JSON.parse(data);
      return parsed.route || null;
    }
  } catch (error) {
    console.error("Error loading last route:", error);
  }
  return null;
});

// Upload status IPC handlers
ipcMain.handle("set-upload-in-progress", (_event, inProgress: boolean) => {
  isUploadInProgress = inProgress;
  return true;
});

registerChatTaskbarIpcHandlers(
  ipcMain,
  () => mainWindow,
  chatTaskbarController,
);

/** `progress` 0–1 for determinate; `null` clears the taskbar / dock progress overlay. */
ipcMain.handle(
  "set-taskbar-upload-progress",
  (_event, progress: number | null) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return false;
    }
    if (progress === null || Number.isNaN(progress)) {
      mainWindow.setProgressBar(-1);
    } else {
      const clamped = Math.min(1, Math.max(0, progress));
      mainWindow.setProgressBar(clamped);
    }
    return true;
  },
);

ipcMain.handle(
  "search-genius-lyrics",
  async (_event, query: LocalGeniusSearchQuery) => {
    const startedAt = performance.now();
    const params = normalizeLocalGeniusSearchQuery(query ?? {});
    try {
      const tracks = await localLyricsImportService.searchGeniusTracks(params, {
        fetchLyrics: false,
      });
      return tracks;
    } catch (error) {
      console.error("Local Genius search failed:", error);
      throw error;
    }
  },
);

ipcMain.handle("fetch-genius-lyrics", async (_event, targetUrl: string) => {
  const url = new URL(targetUrl);
  if (url.protocol !== "https:" || url.hostname !== "genius.com") {
    throw new Error("Only Genius song pages can be fetched locally.");
  }

  const lyricsWindow = new BrowserWindow({
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      partition: WORSHIPSYNC_SESSION_PARTITION,
      backgroundThrottling: getBackgroundThrottlingForRole("incidental-popup"),
    },
  });

  try {
    await Promise.race([
      lyricsWindow.loadURL(url.toString(), {
        userAgent:
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
      }),
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error("Genius page load timed out.")),
          10000,
        ),
      ),
    ]);

    const lyrics = await lyricsWindow.webContents.executeJavaScript(`
      Array.from(document.querySelectorAll("#lyrics-root [data-lyrics-container='true']"))
        .map((container) => {
          const clone = container.cloneNode(true);
          clone
            .querySelectorAll("[data-exclude-from-selection='true']")
            .forEach((excluded) => excluded.remove());
          clone.querySelectorAll("br").forEach((lineBreak) => {
            lineBreak.replaceWith(document.createTextNode("\\n"));
          });
          return (clone.textContent || "").trim();
        })
        .filter(Boolean)
        .join("\\n")
    `);

    return { ok: true, status: 200, lyrics };
  } finally {
    if (!lyricsWindow.isDestroyed()) lyricsWindow.destroy();
  }
});
