import { renderHook, waitFor } from "@testing-library/react";
import { useAppInstallChrome } from "./useAppInstallChrome";
import * as githubRelease from "../utils/githubRelease";
import * as platform from "../utils/platform";
import * as platformCapabilities from "../utils/platformCapabilities";

describe("useAppInstallChrome", () => {
  afterEach(() => {
    jest.restoreAllMocks();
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

    const { result } = renderHook(() => useAppInstallChrome());

    expect(result.current.installMenuItems).toEqual([]);
    expect(result.current.installHelpDialogs).toBeNull();
    expect(addEventListener).not.toHaveBeenCalledWith("beforeinstallprompt", expect.any(Function));
    expect(getReleaseUrl).not.toHaveBeenCalled();
    expect(fetchWindowsInstaller).not.toHaveBeenCalled();
    expect(fetchMacInstaller).not.toHaveBeenCalled();
    expect(fetchLinuxInstaller).not.toHaveBeenCalled();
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
});
