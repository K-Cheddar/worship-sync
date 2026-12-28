import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from "electron";
import type { WindowType } from "./windowState";
import type { LocalAssetMetadata } from "./localAssetStore";
import type {
  ViewMediaInFolderReference,
  ViewMediaInFolderResult,
} from "../src/types/mediaReveal";
import type {
  ElectronFindInPageResult,
  PreparedVideoMetrics,
} from "../src/types/electron";
import type { ResourcePolicy } from "./resourceGovernor";
import type { ChatTaskbarScope, ChatTaskbarUnreadState } from "./chatTaskbar";
import { createSharedEventSubscription } from "./rendererSubscription";

const preparedVideoMetricsSubscription = createSharedEventSubscription<PreparedVideoMetrics>((publish) => {
  const listener = (_: Electron.IpcRendererEvent, value: unknown) => publish(value as PreparedVideoMetrics);
  ipcRenderer.on("prepared-video-metrics", listener);
  void ipcRenderer.invoke("subscribe-prepared-video-metrics").catch(() => undefined);
  return () => {
    ipcRenderer.removeListener("prepared-video-metrics", listener);
    void ipcRenderer.invoke("unsubscribe-prepared-video-metrics").catch(() => undefined);
  };
});

const resourceGovernorSubscription = createSharedEventSubscription<ResourcePolicy>((publish) => {
  const listener = (_: Electron.IpcRendererEvent, value: unknown) => publish(value as ResourcePolicy);
  ipcRenderer.on("resource-governor-policy", listener);
  void ipcRenderer.invoke("subscribe-resource-governor-policy").catch(() => undefined);
  return () => {
    ipcRenderer.removeListener("resource-governor-policy", listener);
    void ipcRenderer.invoke("unsubscribe-resource-governor-policy").catch(() => undefined);
  };
});

const displayTopologySubscription = createSharedEventSubscription<void>((publish) => {
  const listener = () => publish();
  ipcRenderer.on("displays-changed", listener);
  return () => ipcRenderer.removeListener("displays-changed", listener);
});

const findInPageResultsSubscription = createSharedEventSubscription<ElectronFindInPageResult>((publish) => {
  const listener = (_: Electron.IpcRendererEvent, value: unknown) =>
    publish(value as ElectronFindInPageResult);
  ipcRenderer.on("find-in-page-result", listener);
  return () => ipcRenderer.removeListener("find-in-page-result", listener);
});

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
contextBridge.exposeInMainWorld("electronAPI", {
  getAppVersion: () => ipcRenderer.invoke("get-app-version"),
  getPlatform: () => ipcRenderer.invoke("get-platform"),
  isElectron: () => ipcRenderer.invoke("is-electron"),
  isDev: () => ipcRenderer.invoke("is-dev"),
  findInPage: (request: {
    query: string;
    sessionId: string;
    forward: boolean;
    findNext: boolean;
  }) => ipcRenderer.invoke("find-in-page", request),
  stopFindInPage: (sessionId: string) =>
    ipcRenderer.invoke("stop-find-in-page", sessionId),
  onFindInPageResults: (callback: (result: ElectronFindInPageResult) => void) =>
    findInPageResultsSubscription.subscribe(callback),
  openExternalUrl: (url: string, options?: { allowArbitraryHttps?: boolean }) =>
    ipcRenderer.invoke("open-external-url", url, options),
  fetchGeniusLyrics: (url: string) =>
    ipcRenderer.invoke("fetch-genius-lyrics", url),
  searchGeniusLyrics: (query: {
    trackName: string;
    artistName?: string;
    albumName?: string;
  }) => ipcRenderer.invoke("search-genius-lyrics", query),

  // Window management - all generic handlers
  openWindow: (windowType: WindowType, surface?: string) =>
    ipcRenderer.invoke("open-window", windowType, surface),
  closeWindow: (windowType: WindowType) =>
    ipcRenderer.invoke("close-window", windowType),
  focusWindow: (windowType: WindowType) =>
    ipcRenderer.invoke("focus-window", windowType),
  toggleWindowFullscreen: (windowType: WindowType) =>
    ipcRenderer.invoke("toggle-window-fullscreen", windowType),
  moveWindowToDisplay: (windowType: WindowType, displayId: number) =>
    ipcRenderer.invoke("move-window-to-display", windowType, displayId),
  openWindowOnDisplay: (
    windowType: WindowType,
    displayId: number,
    surface?: string,
  ) =>
    ipcRenderer.invoke("open-window-on-display", windowType, displayId, surface),
  setDisplayPreference: (windowType: WindowType, displayId: number) =>
    ipcRenderer.invoke("set-display-preference", windowType, displayId),
  setWindowAlwaysOnTop: (windowType: WindowType, enabled: boolean) =>
    ipcRenderer.invoke("set-window-always-on-top", windowType, enabled),
  getDisplays: () => ipcRenderer.invoke("get-displays"),
  onDisplaysChanged: (callback: () => void) =>
    displayTopologySubscription.subscribe(callback),
  identifyDisplay: (displayId: number, generation: number) =>
    ipcRenderer.invoke("identify-display", displayId, generation),
  identifyDisplayForWindow: (windowType: WindowType, generation: number) =>
    ipcRenderer.invoke("identify-display-for-window", windowType, generation),
  hideIdentifyDisplay: () => ipcRenderer.invoke("hide-identify-display"),
  cancelIdentifyDisplay: (generation: number) =>
    ipcRenderer.invoke("cancel-identify-display", generation),
  getWindowStates: (windowKeys?: string[]) =>
    ipcRenderer.invoke("get-window-states", windowKeys),
  refreshDisplayWindows: () =>
    ipcRenderer.invoke("refresh-display-windows") as Promise<number>,

  // Event listeners
  onWindowStateChanged: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on("window-state-changed", listener);
    return () => ipcRenderer.removeListener("window-state-changed", listener);
  },

  // Auto-updater
  checkForUpdates: () => ipcRenderer.invoke("check-for-updates"),
  getDesktopUpdateCapabilities: () =>
    ipcRenderer.invoke("get-desktop-update-capabilities") as Promise<{
      autoUpdate: boolean;
      manualReleaseDownload: boolean;
    }>,
  openDesktopReleaseDownload: () =>
    ipcRenderer.invoke("open-desktop-release-download") as Promise<{
      ok: boolean;
      error?: string;
    }>,
  installUpdate: () =>
    ipcRenderer.invoke("quit-and-install") as Promise<
      | { ok: true }
      | {
          ok: false;
          reason?: string;
          error?: string;
        }
    >,
  onUpdateAvailable: (
    callback: (info: { version: string; releaseDate?: string }) => void,
  ) => {
    const listener = (
      _: Electron.IpcRendererEvent,
      info: { version: string; releaseDate?: string },
    ) => callback(info);
    ipcRenderer.on("update-available", listener);
    return () => ipcRenderer.removeListener("update-available", listener);
  },
  onUpdateNotAvailable: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on("update-not-available", listener);
    return () => ipcRenderer.removeListener("update-not-available", listener);
  },
  onUpdateDownloaded: (callback: (info: { version: string }) => void) => {
    const listener = (
      _: Electron.IpcRendererEvent,
      info: { version: string },
    ) => callback(info);
    ipcRenderer.on("update-downloaded", listener);
    return () => ipcRenderer.removeListener("update-downloaded", listener);
  },
  onUpdateDownloadProgress: (
    callback: (progress: {
      percent: number;
      transferred: number;
      total: number;
    }) => void,
  ) => {
    const listener = (
      _: Electron.IpcRendererEvent,
      progress: { percent: number; transferred: number; total: number },
    ) => callback(progress);
    ipcRenderer.on("update-download-progress", listener);
    return () =>
      ipcRenderer.removeListener("update-download-progress", listener);
  },
  onUpdateError: (callback: (error: { message: string }) => void) => {
    const listener = (
      _: Electron.IpcRendererEvent,
      error: { message: string },
    ) => callback(error);
    ipcRenderer.on("update-error", listener);
    return () => ipcRenderer.removeListener("update-error", listener);
  },

  onDesktopAuthCallback: (
    callback: (payload: { desktopAuthId: string }) => void,
  ) => {
    void ipcRenderer.invoke("desktop-auth-listener-ready");
    const listener = (
      _: Electron.IpcRendererEvent,
      payload: { desktopAuthId: string },
    ) => callback(payload);
    ipcRenderer.on("desktop-auth-callback", listener);
    return () => ipcRenderer.removeListener("desktop-auth-callback", listener);
  },

  // Media cache
  downloadMedia: (url: string) => ipcRenderer.invoke("download-media", url),
  ensureMediaCached: (urls: string[]) =>
    ipcRenderer.invoke("ensure-media-cached", urls),
  getMediaCacheMap: () =>
    ipcRenderer.invoke("get-media-cache-map") as Promise<
      Record<string, string>
    >,
  getPreparedVideoSources: () => ipcRenderer.invoke("get-prepared-video-sources"),
  getLocalMediaPath: (url: string) =>
    ipcRenderer.invoke("get-local-media-path", url),
  showMediaInFolder: (reference: ViewMediaInFolderReference) =>
    ipcRenderer.invoke("show-media-in-folder", reference) as Promise<ViewMediaInFolderResult>,
  cleanupUnusedMedia: (usedUrls: string[]) =>
    ipcRenderer.invoke("cleanup-unused-media", usedUrls),
  syncMediaCache: (mediaUrls: string[]) =>
    ipcRenderer.invoke("sync-media-cache", mediaUrls),
  getPreparedVideoMetrics: () => ipcRenderer.invoke("get-prepared-video-metrics"),
  subscribePreparedVideoMetrics: (callback: (metrics: PreparedVideoMetrics) => void) =>
    preparedVideoMetricsSubscription.subscribe(callback),
  getResourceGovernorPolicy: () => ipcRenderer.invoke("get-resource-governor-policy"),
  subscribeResourceGovernorPolicy: (callback: (policy: ResourcePolicy) => void) =>
    resourceGovernorSubscription.subscribe(callback),

  // App-managed local assets. Native paths stay inside the preload/main
  // boundary; renderers receive only metadata and a streamable protocol URL.
  importLocalAsset: (
    file: File,
    metadata: LocalAssetMetadata,
  ) =>
    ipcRenderer.invoke("import-local-asset", {
      ...metadata,
      sourcePath: webUtils.getPathForFile(file),
    }),
  importLocalAssetBytes: (data: ArrayBuffer, metadata: LocalAssetMetadata) =>
    ipcRenderer.invoke("import-local-asset-bytes", { ...metadata, data }),
  getLocalAsset: (assetId: string) =>
    ipcRenderer.invoke("get-local-asset", assetId),
  linkLocalVideoFile: (workspaceId: string) =>
    ipcRenderer.invoke("link-local-video-file", { workspaceId }),
  linkSelectedLocalVideoFile: (workspaceId: string, file: File) =>
    ipcRenderer.invoke("link-selected-local-video-file", {
      workspaceId,
      sourcePath: webUtils.getPathForFile(file),
    }),
  commitRelinkLocalVideoFile: (assetId: string, candidateId: string) =>
    ipcRenderer.invoke("commit-relink-local-video-file", { assetId, candidateId }),
  getLocalVideoRelinkStatus: (assetId: string, candidateId: string) =>
    ipcRenderer.invoke("get-local-video-relink-status", { assetId, candidateId }),
  onLocalVideoAssetChanged: (callback: (assetId: string) => void) => {
    const handler = (_event: IpcRendererEvent, assetId: unknown) => {
      if (typeof assetId === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(assetId)) callback(assetId);
    };
    ipcRenderer.on("local-video-asset-changed", handler);
    return () => ipcRenderer.removeListener("local-video-asset-changed", handler);
  },
  notifyLocalVideoAssetChanged: (assetId: string, contentHash: string) =>
    ipcRenderer.invoke("notify-local-video-asset-changed", { assetId, contentHash }),
  relinkLocalVideoFile: (assetId: string) =>
    ipcRenderer.invoke("relink-local-video-file", assetId),

  // Screens and windows available to capture as live media on this computer.
  getDesktopCaptureSources: (options?: { withThumbnails?: boolean }) =>
    ipcRenderer.invoke("get-desktop-capture-sources", options),
  deleteLocalAsset: (assetId: string) =>
    ipcRenderer.invoke("delete-local-asset", assetId),

  // Video jobs and temporary paths stay in the main process. The renderer gets
  // only inspection data, progress and managed local-asset metadata.
  isVideoDownloaderAvailable: () => ipcRenderer.invoke("is-video-downloader-available"),
  inspectVideoUrl: (url: string) => ipcRenderer.invoke("inspect-video-url", url),
  startVideoDownload: (input: { jobId: string; inspectionId: string; quality: number | "best"; destinationDirectoryId?: string }) =>
    ipcRenderer.invoke("start-video-download", input),
  cancelVideoDownload: (jobId: string) => ipcRenderer.invoke("cancel-video-download", jobId),
  importDownloadedVideo: (input: { jobId: string; workspaceId: string; width: number; height: number }) =>
    ipcRenderer.invoke("import-downloaded-video", input),
  uploadDownloadedVideoToMux: (jobId: string, url: string) =>
    ipcRenderer.invoke("upload-downloaded-video-to-mux", { jobId, url }),
  uploadLocalVideoAssetToMux: (input: { jobId: string; assetId: string; url: string }) =>
    ipcRenderer.invoke("upload-local-video-asset-to-mux", input),
  cleanupVideoDownload: (jobId: string) => ipcRenderer.invoke("cleanup-video-download", jobId),
  getVideoDownloadPreferences: () => ipcRenderer.invoke("get-video-download-preferences"),
  updateVideoDownloadPreferences: (preferences: { saveOutsideWorshipSync?: boolean; uploadToCloud?: boolean }) =>
    ipcRenderer.invoke("update-video-download-preferences", preferences),
  chooseVideoDownloadDirectory: () => ipcRenderer.invoke("choose-video-download-directory"),
  saveDownloadedVideoExternally: (input: { jobId: string; workspaceId: string; displayName: string; width: number; height: number }) =>
    ipcRenderer.invoke("save-downloaded-video-externally", input),
  onVideoDownloadProgress: (callback: (event: unknown) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, value: unknown) => callback(value);
    ipcRenderer.on("video-download-progress", listener);
    return () => ipcRenderer.removeListener("video-download-progress", listener);
  },

  // Route persistence
  saveLastRoute: (route: string) =>
    ipcRenderer.invoke("save-last-route", route),
  getLastRoute: () => ipcRenderer.invoke("get-last-route"),

  // Upload status
  setUploadInProgress: (inProgress: boolean) =>
    ipcRenderer.invoke("set-upload-in-progress", inProgress),
  setTaskbarUploadProgress: (progress: number | null) =>
    ipcRenderer.invoke("set-taskbar-upload-progress", progress),
  setChatTaskbarUnreadState: (state: ChatTaskbarUnreadState) =>
    ipcRenderer.invoke("set-chat-taskbar-unread", state),
  requestChatTaskbarAttention: (scope: ChatTaskbarScope) =>
    ipcRenderer.invoke("request-chat-taskbar-attention", scope),
});

// Expose a flag to indicate we're running in Electron
contextBridge.exposeInMainWorld("__ELECTRON__", true);
