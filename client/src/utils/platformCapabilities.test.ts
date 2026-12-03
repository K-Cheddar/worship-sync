import {
  canInitializePresentationRuntime,
  getPlatformCapabilities,
  getPlatformRouteFallback,
  getRequiredCapabilityForPath,
  isPlatformPathAvailable,
  resolvePlatformCapabilities,
} from "./platformCapabilities";
import * as environment from "./environment";

describe("platform capabilities", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("keeps browser, PWA, and Electron capabilities enabled and restricts native presentation individually", () => {
    const webCapabilities = resolvePlatformCapabilities(false);
    const nativeCapabilities = resolvePlatformCapabilities(true);

    expect(webCapabilities).toEqual(
      expect.objectContaining({
        presentationController: true,
        overlayController: true,
        auxiliaryControllers: true,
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
        presentationController: false,
        overlayController: false,
        auxiliaryControllers: false,
        displayOutputs: false,
        livePresentation: false,
        outputControl: false,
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
    expect(canInitializePresentationRuntime(nativeCapabilities)).toBe(false);
    expect(canInitializePresentationRuntime(webCapabilities)).toBe(true);
  });

  it("resolves from Capacitor native state rather than browser dimensions", () => {
    jest.spyOn(environment, "isCapacitorNative").mockReturnValue(true);
    expect(getPlatformCapabilities().displayOutputs).toBe(false);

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

    const nativeCapabilities = resolvePlatformCapabilities(true);
    expect(isPlatformPathAvailable("/song-library", nativeCapabilities)).toBe(
      true,
    );
    expect(
      isPlatformPathAvailable("/controller/outline", nativeCapabilities),
    ).toBe(false);
    expect(getPlatformRouteFallback("/controller/songs")).toBe("/song-library");
    expect(getPlatformRouteFallback("/monitor")).toBe("/home");
  });
});
