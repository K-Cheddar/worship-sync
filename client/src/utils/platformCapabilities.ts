import { isCapacitorNative } from "./environment";

export type PlatformCapability =
  | "presentationController"
  | "overlayController"
  | "auxiliaryControllers"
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

export type PlatformCapabilities = Readonly<Record<PlatformCapability, boolean>>;

const WEB_CAPABILITIES: PlatformCapabilities = {
  presentationController: true,
  overlayController: true,
  auxiliaryControllers: true,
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

/**
 * Native restrictions are explicit, per-feature switches. Re-enable an
 * individual feature here when its Capacitor workflow is ready.
 */
const CAPACITOR_CAPABILITIES: PlatformCapabilities = {
  ...WEB_CAPABILITIES,
  presentationController: false,
  overlayController: false,
  auxiliaryControllers: false,
  displayOutputs: false,
  livePresentation: false,
  outputControl: false,
};

export const resolvePlatformCapabilities = (
  isNativeCapacitor: boolean,
): PlatformCapabilities =>
  isNativeCapacitor ? CAPACITOR_CAPABILITIES : WEB_CAPABILITIES;

export const getPlatformCapabilities = (): PlatformCapabilities =>
  resolvePlatformCapabilities(isCapacitorNative());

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
