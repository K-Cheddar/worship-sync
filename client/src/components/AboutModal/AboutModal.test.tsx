import { App } from "@capacitor/app";
import { render, screen } from "@testing-library/react";
import AboutModal from "./AboutModal";
import * as platformCapabilities from "../../utils/platformCapabilities";
import * as versionUtils from "../../utils/versionUtils";
import * as serviceWorkerRegistration from "../../serviceWorkerRegistration";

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
});
