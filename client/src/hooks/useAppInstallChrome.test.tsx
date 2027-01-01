import { renderHook, waitFor } from "@testing-library/react";
import { useAppInstallChrome } from "./useAppInstallChrome";
import * as githubRelease from "../utils/githubRelease";
import * as platform from "../utils/platform";
import * as platformCapabilities from "../utils/platformCapabilities";

const mockUsePwaInstallPrompt = jest.fn();

jest.mock("./usePwaInstallPrompt", () => ({
  usePwaInstallPrompt: (...args: unknown[]) => mockUsePwaInstallPrompt(...args),
}));

describe("useAppInstallChrome", () => {
  beforeEach(() => {
    mockUsePwaInstallPrompt.mockReturnValue({
      canShowInstall: false,
      installPwa: jest.fn(),
      isStandalone: false,
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockUsePwaInstallPrompt.mockReset();
  });

  it("does not initialize installation prompts, dialogs, or desktop release lookups on native", () => {
    jest.spyOn(platformCapabilities, "getPlatformCapabilities").mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    const addEventListener = jest.spyOn(window, "addEventListener");
    const getReleaseUrl = jest.spyOn(githubRelease, "getLatestReleaseUrl");
    const fetchWindowsInstaller = jest.spyOn(githubRelease, "fetchLatestWindowsInstallerUrl");
    const fetchMacInstaller = jest.spyOn(githubRelease, "fetchLatestMacInstallerUrl");
    const fetchLinuxInstaller = jest.spyOn(githubRelease, "fetchLatestLinuxInstallerUrl");
    const fetchAndroidRelease = jest.spyOn(githubRelease, "fetchLatestAndroidRelease");

    const { result } = renderHook(() => useAppInstallChrome());

    expect(result.current.installMenuItems).toEqual([]);
    expect(result.current.installHelpDialogs).toBeNull();
    expect(addEventListener).not.toHaveBeenCalledWith("beforeinstallprompt", expect.any(Function));
    expect(getReleaseUrl).not.toHaveBeenCalled();
    expect(fetchWindowsInstaller).not.toHaveBeenCalled();
    expect(fetchMacInstaller).not.toHaveBeenCalled();
    expect(fetchLinuxInstaller).not.toHaveBeenCalled();
    expect(fetchAndroidRelease).not.toHaveBeenCalled();
  });

  it("keeps desktop browser installer options and release lookup available", async () => {
    jest.spyOn(platformCapabilities, "getPlatformCapabilities").mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("desktop-browser"),
    );
    jest.spyOn(platform, "getAppOs").mockReturnValue("windows");
    jest.spyOn(githubRelease, "getLatestReleaseUrl").mockReturnValue("https://example.test/releases/latest");
    const fetchWindowsInstaller = jest
      .spyOn(githubRelease, "fetchLatestWindowsInstallerUrl")
      .mockResolvedValue("https://example.test/WorshipSyncSetup.exe");
    jest.spyOn(githubRelease, "fetchLatestMacInstallerUrl").mockResolvedValue(null);
    jest.spyOn(githubRelease, "fetchLatestLinuxInstallerUrl").mockResolvedValue(null);

    const { result } = renderHook(() => useAppInstallChrome());

    await waitFor(() => expect(fetchWindowsInstaller).toHaveBeenCalledTimes(1));
    expect(result.current.installMenuItems).toHaveLength(1);
    expect(result.current.installMenuItems[0].subItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: "Download Windows app" }),
      ]),
    );
    expect(result.current.installHelpDialogs).not.toBeNull();
  });

  it("offers the published Android APK separately from the web app install", async () => {
    jest.spyOn(platformCapabilities, "getPlatformCapabilities").mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("mobile-browser"),
    );
    jest.spyOn(platform, "getAppOs").mockReturnValue("android");
    const installPwa = jest.fn().mockResolvedValue(undefined);
    mockUsePwaInstallPrompt.mockReturnValue({
      canShowInstall: true,
      installPwa,
      isStandalone: false,
    });
    jest.spyOn(githubRelease, "fetchLatestAndroidRelease").mockResolvedValue({
      status: "available",
      release: {
        versionName: "2.55.0",
        versionCode: 2_055_000,
        apkUrl: "https://github.com/K-Cheddar/worship-sync/releases/download/v2.55.0/WorshipSync-Android-2.55.0.apk",
        sha256: "b2".repeat(32),
        signingCertificateSha256: "a1".repeat(32),
      },
    });
    const openSpy = jest.spyOn(window, "open").mockImplementation(() => null);

    const { result } = renderHook(() => useAppInstallChrome());
    await waitFor(() => expect(result.current.installMenuItems[0]?.subItems).toHaveLength(2));
    const actions = result.current.installMenuItems[0].subItems ?? [];
    expect(actions.map((action) => action.text)).toEqual([
      "Download Android app",
      "Install web app",
    ]);
    actions[0].onClick?.();
    expect(openSpy).toHaveBeenCalledWith(
      "https://github.com/K-Cheddar/worship-sync/releases/download/v2.55.0/WorshipSync-Android-2.55.0.apk",
      "_blank",
      "noopener,noreferrer",
    );
    actions[1].onClick?.();
    expect(installPwa).toHaveBeenCalledTimes(1);
    openSpy.mockRestore();
  });

  it("keeps Android APK discovery independent of PWA installation availability", async () => {
    jest.spyOn(platformCapabilities, "getPlatformCapabilities").mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("mobile-browser"),
    );
    jest.spyOn(platform, "getAppOs").mockReturnValue("android");
    mockUsePwaInstallPrompt.mockReturnValue({
      canShowInstall: false,
      installPwa: jest.fn(),
      isStandalone: false,
    });
    jest.spyOn(githubRelease, "fetchLatestAndroidRelease").mockResolvedValue({
      status: "available",
      release: {
        versionName: "2.60.1",
        versionCode: 2_060_001,
        apkUrl: "https://github.com/K-Cheddar/worship-sync/releases/download/v2.60.1/WorshipSync-Android-2.60.1.apk",
        sha256: "a5ab94d796a2d3b7283396ff3c0cf6610612dba195980c6cce7f79504f3b708e",
        signingCertificateSha256: "55fd98d2c9132b541ac7db42d94540d25edc8b318f273baa63406ff5b0584903",
      },
    });

    const { result } = renderHook(() => useAppInstallChrome());
    await waitFor(() => expect(result.current.installMenuItems[0]?.subItems).toHaveLength(2));
    expect(result.current.installMenuItems[0].subItems?.map((action) => action.text)).toEqual([
      "Download Android app",
      "Install web app",
    ]);
  });

  it("keeps the web install available and hides Android download when no APK is published", async () => {
    jest.spyOn(platformCapabilities, "getPlatformCapabilities").mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("mobile-browser"),
    );
    jest.spyOn(platform, "getAppOs").mockReturnValue("android");
    const installPwa = jest.fn().mockResolvedValue(undefined);
    mockUsePwaInstallPrompt.mockReturnValue({
      canShowInstall: true,
      installPwa,
      isStandalone: false,
    });
    jest.spyOn(githubRelease, "fetchLatestAndroidRelease").mockResolvedValue({ status: "none" });

    const { result } = renderHook(() => useAppInstallChrome());
    await waitFor(() => expect(githubRelease.fetchLatestAndroidRelease).toHaveBeenCalledTimes(1));
    expect(result.current.installMenuItems[0].subItems).toBeUndefined();
    result.current.installMenuItems[0].onClick?.();
    expect(installPwa).toHaveBeenCalledTimes(1);
  });

  it("keeps iOS browser installation on the existing web app path", async () => {
    jest.spyOn(platformCapabilities, "getPlatformCapabilities").mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("mobile-browser"),
    );
    jest.spyOn(platform, "getAppOs").mockReturnValue("ios");
    const fetchAndroidRelease = jest.spyOn(githubRelease, "fetchLatestAndroidRelease");
    const installPwa = jest.fn().mockResolvedValue(undefined);
    mockUsePwaInstallPrompt.mockReturnValue({
      canShowInstall: true,
      installPwa,
      isStandalone: false,
    });

    const { result } = renderHook(() => useAppInstallChrome());

    expect(fetchAndroidRelease).not.toHaveBeenCalled();
    expect(result.current.installMenuItems[0].subItems).toBeUndefined();
    result.current.installMenuItems[0].onClick?.();
    expect(installPwa).toHaveBeenCalledTimes(1);
  });
});
