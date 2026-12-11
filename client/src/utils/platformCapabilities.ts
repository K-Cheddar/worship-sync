import { getAppSurface, type AppSurface } from "./platform";

export type PlatformCapability =
  | "presentationController"
  | "overlayController"
  | "auxiliaryControllers"
  | "displayOutputMetadata"
  | "displayOutputs"
  | "livePresentation"
  | "outputControl"
  | "boardModeration"
  | "creditsEditor"
  | "songLibrary"
  | "servicePlans"
  | "currentServiceWorkspace"
  | "scheduling"
  | "teamManagement"
  | "resourceManagement";

export type PlatformCapabilities = Readonly<Record<PlatformCapability, boolean>> & {
  surface: AppSurface;
  browserInstallation: boolean;
  pwaInstallationPrompt: boolean;
  desktopInstallerDownloads: boolean;
  webUpdates: boolean;
  desktopUpdates: boolean;
  nativeAppInfo: boolean;
  externalProviderAuthentication: boolean;
};

const WEB_FEATURE_CAPABILITIES: Readonly<Record<PlatformCapability, boolean>> = {
  presentationController: true,
  overlayController: true,
  auxiliaryControllers: true,
  displayOutputMetadata: true,
  displayOutputs: true,
  livePresentation: true,
  outputControl: true,
  boardModeration: true,
  creditsEditor: true,
  songLibrary: true,
  servicePlans: true,
  currentServiceWorkspace: true,
  scheduling: true,
  teamManagement: true,
  resourceManagement: true,
};

/** Native restrictions and shell-specific services are centralized here. */
export const resolvePlatformCapabilities = (
  surface: AppSurface,
): PlatformCapabilities => {
  const isNativeCapacitor = surface === "capacitor";
  const isDesktopBrowser = surface === "desktop-browser";
  const supportsBrowserInstall =
    surface === "desktop-browser" || surface === "mobile-browser";
  const webUpdates =
    surface === "desktop-browser" || surface === "mobile-browser" || surface === "pwa";

  return {
    ...WEB_FEATURE_CAPABILITIES,
    ...(isNativeCapacitor
      ? {
          // Controllers publish to other devices through Firebase; this does
          // not require native display rendering or Electron window APIs.
          presentationController: true,
          overlayController: true,
          auxiliaryControllers: true,
          displayOutputMetadata: true,
          displayOutputs: false,
          livePresentation: true,
          outputControl: true,
        }
      : {}),
    surface,
    browserInstallation: supportsBrowserInstall,
    pwaInstallationPrompt: supportsBrowserInstall,
    desktopInstallerDownloads: isDesktopBrowser,
    webUpdates,
    desktopUpdates: surface === "electron",
    nativeAppInfo: isNativeCapacitor,
    // Capacitor uses the same Firebase web flow in a system browser, then
    // returns through the native desktop-auth broker. Provider auth never runs
    // inside the embedded WebView.
    externalProviderAuthentication: true,
  };
};

export const getPlatformCapabilities = (): PlatformCapabilities =>
  resolvePlatformCapabilities(getAppSurface());

const DISPLAY_OUTPUT_PATHS = new Set([
  "/projector",
  "/projector-full",
  "/monitor",
  "/stream",
  "/stream-info",
  "/credits",
  "/boards/display",
  "/display/pair",
]);

const stripRouteSuffix = (pathname: string): string =>
  pathname.split(/[?#]/, 1)[0].replace(/\/+$/, "") || "/";

export const getRequiredCapabilityForPath = (
  pathname: string,
): PlatformCapability | null => {
  const path = stripRouteSuffix(pathname);

  if (path === "/controller" || path.startsWith("/controller/")) {
    return "presentationController";
  }
  if (path === "/overlay-controller") return "overlayController";
  if (path === "/aux-controller" || path.startsWith("/aux-controller/")) {
    return "auxiliaryControllers";
  }
  if (path === "/account/controllers" || path.startsWith("/account/controllers/")) {
    return "auxiliaryControllers";
  }
  if (path === "/song-library" || path.startsWith("/song-library/")) {
    return "songLibrary";
  }
  if (
    path === "/teams-and-services/plans" ||
    path.startsWith("/teams-and-services/plans/")
  ) {
    return "servicePlans";
  }
  if (
    path === "/teams-and-services/services" ||
    path.startsWith("/teams-and-services/services/")
  ) {
    return "servicePlans";
  }
  if (path === "/current-service/view") return "servicePlans";
  if (path === "/current-service" || path.startsWith("/current-service/")) {
    return "currentServiceWorkspace";
  }
  if (path === "/my-schedule" || path.startsWith("/my-schedule/")) {
    return "scheduling";
  }
  if (path === "/resources" || path.startsWith("/resources/")) {
    return "resourceManagement";
  }
  if (
    path === "/teams-and-services" ||
    path.startsWith("/teams-and-services/") ||
    path === "/teams" ||
    path.startsWith("/teams/")
  ) {
    return "teamManagement";
  }
  if (DISPLAY_OUTPUT_PATHS.has(path) || /^\/boards\/present\/[^/]+$/.test(path)) {
    return "displayOutputs";
  }
  if (path === "/boards/controller") return "boardModeration";
  if (path === "/credits-editor") return "creditsEditor";
  if (path === "/workstation/pair" || path === "/workstation/operator") {
    return "presentationController";
  }

  return null;
};

export const isPlatformPathAvailable = (
  pathname: string,
  capabilities: PlatformCapabilities = getPlatformCapabilities(),
): boolean => {
  const requiredCapability = getRequiredCapabilityForPath(pathname);
  return !requiredCapability || capabilities[requiredCapability];
};

export const getPlatformRouteFallback = (pathname: string): string => {
  const path = stripRouteSuffix(pathname);
  if (path === "/controller/songs/create") return "/song-library/create";
  if (path === "/controller/songs" || path.startsWith("/controller/songs/")) {
    return "/song-library";
  }
  return "/home";
};

/** Shared gate for runtime managers that only serve presentation surfaces. */
export const canInitializePresentationRuntime = (
  capabilities: PlatformCapabilities = getPlatformCapabilities(),
): boolean =>
  capabilities.presentationController ||
  capabilities.overlayController ||
  capabilities.auxiliaryControllers ||
  capabilities.displayOutputs ||
  capabilities.livePresentation ||
  capabilities.outputControl;

const NATIVE_PRESENTATION_RUNTIME_PREFIXES = [
  "/controller",
  "/overlay-controller",
  "/aux-controller",
  "/current-service",
  "/teams-and-services/plans",
];

/**
 * Web keeps its existing always-on presentation synchronization. Native apps
 * retain only the small profile/output registries at Home and attach live
 * presentation listeners when a supported controller or service workflow is
 * entered.
 */
export const shouldInitializePresentationRuntime = (
  pathname: string,
  capabilities: PlatformCapabilities = getPlatformCapabilities(),
): boolean => {
  if (!canInitializePresentationRuntime(capabilities)) return false;
  if (capabilities.surface !== "capacitor") return true;

  const path = stripRouteSuffix(pathname);
  return NATIVE_PRESENTATION_RUNTIME_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
};

/** Keep only native timer maintenance alive after leaving a presentation route. */
export const shouldKeepTimerMaintenanceForActiveTimer = (
  hasRunningTimer: boolean,
  capabilities: PlatformCapabilities = getPlatformCapabilities(),
): boolean => capabilities.surface === "capacitor" && hasRunningTimer;
