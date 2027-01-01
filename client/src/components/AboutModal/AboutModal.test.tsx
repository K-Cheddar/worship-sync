import { App } from "@capacitor/app";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Capacitor } from "@capacitor/core";
import AboutModal from "./AboutModal";
import * as platformCapabilities from "../../utils/platformCapabilities";
import * as versionUtils from "../../utils/versionUtils";
import * as serviceWorkerRegistration from "../../serviceWorkerRegistration";
import * as githubRelease from "../../utils/githubRelease";
import * as androidExternalBrowser from "../../utils/androidExternalBrowser";
import * as environment from "../../utils/environment";

jest.mock("@capacitor/app", () => ({
  App: { getInfo: jest.fn() },
}));

describe("AboutModal on native", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("shows the installed app version, build, and backend without web update actions", async () => {
    jest.spyOn(platformCapabilities, "getPlatformCapabilities").mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    jest.mocked(App.getInfo).mockResolvedValue({
      name: "WorshipSync",
      id: "net.worshipsync.app",
      version: "5.2.1",
      build: "208",
    });
    jest.spyOn(versionUtils, "getServerVersion").mockResolvedValue("6.0.0");
    const checkForUpdate = jest.spyOn(serviceWorkerRegistration, "checkForUpdate");

    render(<AboutModal isOpen onClose={jest.fn()} updateReadyVersion="6.0.0" />);

    expect(await screen.findByText("Version 5.2.1")).toBeInTheDocument();
    expect(screen.getByText("Build 208")).toBeInTheDocument();
    expect(await screen.findByText("Backend version 6.0.0")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Get latest version" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Check for updates" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Restart to install" })).not.toBeInTheDocument();
    expect(checkForUpdate).not.toHaveBeenCalled();
  });

  it("shows a graceful fallback when Capacitor cannot provide version information", async () => {
    jest.spyOn(platformCapabilities, "getPlatformCapabilities").mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    jest.mocked(App.getInfo).mockRejectedValue(new Error("native info unavailable"));
    jest.spyOn(versionUtils, "getServerVersion").mockResolvedValue(null);

    render(<AboutModal isOpen onClose={jest.fn()} />);

    expect(await screen.findByText("Version information unavailable")).toBeInTheDocument();
    expect(screen.queryByText(/Build/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Get latest version" })).not.toBeInTheDocument();
  });

  it("shows the sanitized API environment in a native development build", async () => {
    jest.spyOn(platformCapabilities, "getPlatformCapabilities").mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    jest.spyOn(environment, "getDevelopmentApiSummary").mockReturnValue(
      "API environment: Development (https://local.worshipsync.net:5000)",
    );
    jest.mocked(App.getInfo).mockResolvedValue({
      name: "WorshipSync",
      id: "net.worshipsync.app",
      version: "2.54.0",
      build: "2054000",
    });
    jest.spyOn(githubRelease, "fetchLatestAndroidRelease").mockResolvedValue({ status: "none" });
    jest.spyOn(versionUtils, "getServerVersion").mockResolvedValue(null);

    render(<AboutModal isOpen onClose={jest.fn()} />);

    expect(await screen.findByText("API environment: Development (https://local.worshipsync.net:5000)")).toBeInTheDocument();
  });

  it("offers only a newer published APK and keeps Android and backend versions separate", async () => {
    const user = userEvent.setup();
    jest.spyOn(platformCapabilities, "getPlatformCapabilities").mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    jest.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    jest.mocked(App.getInfo).mockResolvedValue({
      name: "WorshipSync",
      id: "net.worshipsync.app",
      version: "2.54.0",
      build: "2054000",
    });
    jest.spyOn(versionUtils, "getServerVersion").mockResolvedValue("2.56.0");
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
    const openDownload = jest.spyOn(androidExternalBrowser, "openAndroidReleaseDownload").mockResolvedValue();

    render(<AboutModal isOpen onClose={jest.fn()} />);

    expect(await screen.findByText("Android version 2.55.0 is available. Opening the download will not install it; open the downloaded APK to apply the update.")).toBeInTheDocument();
    expect(screen.getByText("Backend version 2.56.0")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Download update" }));
    expect(openDownload).toHaveBeenCalledWith(
      "https://github.com/K-Cheddar/worship-sync/releases/download/v2.55.0/WorshipSync-Android-2.55.0.apk",
    );
  });

  it("reports v2.60.1 as current at versionCode 2060001", async () => {
    jest.spyOn(platformCapabilities, "getPlatformCapabilities").mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    jest.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    jest.mocked(App.getInfo).mockResolvedValue({
      name: "WorshipSync",
      id: "net.worshipsync.app",
      version: "2.60.1",
      build: "2060001",
    });
    jest.spyOn(versionUtils, "getServerVersion").mockResolvedValue(null);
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

    render(<AboutModal isOpen onClose={jest.fn()} />);

    expect(await screen.findByText("Latest official Android version: 2.60.1. No newer APK is available for this installation.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Download update" })).not.toBeInTheDocument();
  });

  it("offers v2.60.1 as an update to an installation at versionCode 2060000", async () => {
    jest.spyOn(platformCapabilities, "getPlatformCapabilities").mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    jest.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    jest.mocked(App.getInfo).mockResolvedValue({
      name: "WorshipSync",
      id: "net.worshipsync.app",
      version: "2.60.0",
      build: "2060000",
    });
    jest.spyOn(versionUtils, "getServerVersion").mockResolvedValue(null);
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

    render(<AboutModal isOpen onClose={jest.fn()} />);

    expect(await screen.findByText(/Android version 2\.60\.1 is available/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download update" })).toBeInTheDocument();
  });

  it("does not offer an older APK and handles missing Android release assets", async () => {
    jest.spyOn(platformCapabilities, "getPlatformCapabilities").mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    jest.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    jest.mocked(App.getInfo).mockResolvedValue({
      name: "WorshipSync",
      id: "net.worshipsync.app",
      version: "2.54.0",
      build: "2054000",
    });
    jest.spyOn(versionUtils, "getServerVersion").mockResolvedValue(null);
    jest.spyOn(githubRelease, "fetchLatestAndroidRelease").mockResolvedValue({
      status: "available",
      release: {
        versionName: "2.53.0",
        versionCode: 2_053_000,
        apkUrl: "https://example.test/old.apk",
        sha256: "b2".repeat(32),
        signingCertificateSha256: "a1".repeat(32),
      },
    });
    const { rerender } = render(<AboutModal isOpen onClose={jest.fn()} />);
    expect(await screen.findByText(/No newer APK is available for this installation/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Download update" })).not.toBeInTheDocument();

    jest.spyOn(githubRelease, "fetchLatestAndroidRelease").mockResolvedValue({ status: "none" });
    rerender(<AboutModal isOpen={false} onClose={jest.fn()} />);
    rerender(<AboutModal isOpen onClose={jest.fn()} />);
    expect(await screen.findByText("No Android APK is available in an official release yet.")).toBeInTheDocument();
  });
});
