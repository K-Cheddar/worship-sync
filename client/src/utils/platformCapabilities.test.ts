import {
  canInitializePresentationRuntime,
  getPlatformCapabilities,
  getPlatformRouteFallback,
  getRequiredCapabilityForPath,
  isPlatformPathAvailable,
  resolvePlatformCapabilities,
  shouldKeepTimerMaintenanceForActiveTimer,
  shouldInitializePresentationRuntime,
} from "./platformCapabilities";
import * as environment from "./environment";

describe("platform capabilities", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("keeps browser and Electron capabilities enabled and supports native remote controllers", () => {
    const webCapabilities = resolvePlatformCapabilities("desktop-browser");
    const mobileWebCapabilities = resolvePlatformCapabilities("mobile-browser");
    const pwaCapabilities = resolvePlatformCapabilities("pwa");
    const electronCapabilities = resolvePlatformCapabilities("electron");
    const nativeCapabilities = resolvePlatformCapabilities("capacitor");

    expect(webCapabilities).toEqual(
      expect.objectContaining({
        presentationController: true,
        overlayController: true,
        auxiliaryControllers: true,
        displayOutputMetadata: true,
        displayOutputs: true,
        livePresentation: true,
        outputControl: true,
        songLibrary: true,
        servicePlans: true,
        boardModeration: true,
        creditsEditor: true,
      }),
    );
    expect(nativeCapabilities).toEqual(
      expect.objectContaining({
        presentationController: true,
        overlayController: true,
        auxiliaryControllers: true,
        displayOutputMetadata: true,
        displayOutputs: false,
        livePresentation: true,
        outputControl: true,
        songLibrary: true,
        servicePlans: true,
        currentServiceWorkspace: true,
        scheduling: true,
        teamManagement: true,
        resourceManagement: true,
        boardModeration: true,
        creditsEditor: true,
      }),
    );
    expect(mobileWebCapabilities).toEqual(expect.objectContaining({
      browserInstallation: true,
      pwaInstallationPrompt: true,
      desktopInstallerDownloads: false,
      webUpdates: true,
      desktopUpdates: false,
      nativeAppInfo: false,
    }));
    expect(pwaCapabilities).toEqual(expect.objectContaining({
      browserInstallation: false,
      pwaInstallationPrompt: false,
      webUpdates: true,
    }));
    expect(electronCapabilities).toEqual(expect.objectContaining({
      browserInstallation: false,
      webUpdates: false,
      desktopUpdates: true,
    }));
    expect(nativeCapabilities).toEqual(expect.objectContaining({
      browserInstallation: false,
      pwaInstallationPrompt: false,
      desktopInstallerDownloads: false,
      webUpdates: false,
      desktopUpdates: false,
      nativeAppInfo: true,
      externalProviderAuthentication: true,
    }));
    expect(canInitializePresentationRuntime(nativeCapabilities)).toBe(true);
    expect(canInitializePresentationRuntime(webCapabilities)).toBe(true);
    expect(shouldInitializePresentationRuntime("/home", nativeCapabilities)).toBe(false);
    expect(shouldInitializePresentationRuntime("/controller", nativeCapabilities)).toBe(true);
    expect(shouldInitializePresentationRuntime("/aux-controller/overlays", nativeCapabilities)).toBe(true);
    expect(shouldInitializePresentationRuntime("/current-service", nativeCapabilities)).toBe(true);
    expect(shouldInitializePresentationRuntime("/teams-and-services/plans", nativeCapabilities)).toBe(true);
    expect(shouldInitializePresentationRuntime("/projector", nativeCapabilities)).toBe(false);
    expect(shouldInitializePresentationRuntime("/home", webCapabilities)).toBe(true);
    expect(shouldKeepTimerMaintenanceForActiveTimer(true, nativeCapabilities)).toBe(true);
    expect(shouldKeepTimerMaintenanceForActiveTimer(false, nativeCapabilities)).toBe(false);
    expect(shouldKeepTimerMaintenanceForActiveTimer(true, webCapabilities)).toBe(false);
  });

  it("resolves from Capacitor native state rather than browser dimensions", () => {
    jest.spyOn(environment, "isCapacitorNative").mockReturnValue(true);
    expect(getPlatformCapabilities().displayOutputs).toBe(false);
    expect(getPlatformCapabilities().displayOutputMetadata).toBe(true);
    expect(getPlatformCapabilities().webUpdates).toBe(false);

    jest.spyOn(environment, "isCapacitorNative").mockReturnValue(false);
    expect(getPlatformCapabilities().displayOutputs).toBe(true);
  });

  it("maps supported and deferred routes to their owning capability", () => {
    expect(getRequiredCapabilityForPath("/controller/outline")).toBe(
      "presentationController",
    );
    expect(getRequiredCapabilityForPath("/aux-controller/lobby/slides")).toBe(
      "auxiliaryControllers",
    );
    expect(getRequiredCapabilityForPath("/account/controllers")).toBe(
      "auxiliaryControllers",
    );
    expect(getRequiredCapabilityForPath("/projector-full?outputId=room")).toBe(
      "displayOutputs",
    );
    expect(getRequiredCapabilityForPath("/boards/controller")).toBe(
      "boardModeration",
    );
    expect(getRequiredCapabilityForPath("/credits-editor")).toBe(
      "creditsEditor",
    );
    expect(getRequiredCapabilityForPath("/song-library/create")).toBe(
      "songLibrary",
    );
    expect(getRequiredCapabilityForPath("/teams-and-services/plans")).toBe(
      "servicePlans",
    );

    const nativeCapabilities = resolvePlatformCapabilities("capacitor");
    expect(isPlatformPathAvailable("/song-library", nativeCapabilities)).toBe(
      true,
    );
    expect(
      isPlatformPathAvailable("/controller/outline", nativeCapabilities),
    ).toBe(true);
    expect(isPlatformPathAvailable("/overlay-controller", nativeCapabilities)).toBe(true);
    expect(isPlatformPathAvailable("/aux-controller/lobby", nativeCapabilities)).toBe(true);
    expect(isPlatformPathAvailable("/projector", nativeCapabilities)).toBe(false);
    expect(isPlatformPathAvailable("/display/pair", nativeCapabilities)).toBe(false);
    expect(getPlatformRouteFallback("/controller/songs")).toBe("/song-library");
    expect(getPlatformRouteFallback("/monitor")).toBe("/home");
  });
});
