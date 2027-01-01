import { render, screen, waitFor } from "@testing-library/react";
import WebUpdateCoordinator from "./WebUpdateCoordinator";
import {
  getBuildTimeVersion,
  getServerVersionInfo,
} from "../../utils/versionUtils";
import * as platformCapabilities from "../../utils/platformCapabilities";
import {
  checkForUpdate,
  reloadPage,
} from "../../serviceWorkerRegistration";

jest.mock("../../utils/platformCapabilities", () => ({
  ...jest.requireActual("../../utils/platformCapabilities"),
  getPlatformCapabilities: jest.fn(),
}));

jest.mock("../../utils/versionUtils", () => ({
  getBuildTimeVersion: jest.fn(),
  getServerVersionInfo: jest.fn(),
  isNewerVersion: jest.requireActual("../../utils/versionUtils").isNewerVersion,
}));

jest.mock("../../serviceWorkerRegistration", () => ({
  checkForUpdate: jest.fn(),
  reloadPage: jest.fn(),
}));

const mockGetBuildTimeVersion = jest.mocked(getBuildTimeVersion);
const mockGetServerVersionInfo = jest.mocked(getServerVersionInfo);
const mockGetPlatformCapabilities = jest.mocked(platformCapabilities.getPlatformCapabilities);
const mockCheckForUpdate = jest.mocked(checkForUpdate);
const mockReloadPage = jest.mocked(reloadPage);

describe("WebUpdateCoordinator", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetPlatformCapabilities.mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("desktop-browser"),
    );
    mockGetBuildTimeVersion.mockReturnValue("2.23.0");
    mockGetServerVersionInfo.mockResolvedValue({
      version: "2.23.0",
      minSupportedWebVersion: null,
        couchDbAuthMode: "legacy",
    });
    mockCheckForUpdate.mockResolvedValue("updated");
  });

  it("does not interrupt normal web updates", async () => {
    render(<WebUpdateCoordinator isTransparentRoute={false} />);

    await waitFor(() => {
      expect(mockGetServerVersionInfo).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(mockCheckForUpdate).not.toHaveBeenCalled();
  });

  it("blocks an unsupported web version and attempts the required update", async () => {
    mockGetServerVersionInfo.mockResolvedValue({
      version: "2.24.0",
      minSupportedWebVersion: "2.24.0",
        couchDbAuthMode: "legacy",
    });
    mockCheckForUpdate.mockResolvedValue("unavailable");

    render(<WebUpdateCoordinator isTransparentRoute={false} />);

    expect(
      await screen.findByRole("heading", { name: /Update required/i }),
    ).toBeInTheDocument();
    await waitFor(() => {
      expect(mockCheckForUpdate).toHaveBeenCalledTimes(1);
    });
    expect(
      screen.getByText(/Check your connection, then try the update again/i),
    ).toBeInTheDocument();
  });

  it("keeps transparent display routes visually empty during a required update", async () => {
    mockGetServerVersionInfo.mockResolvedValue({
      version: "2.24.0",
      minSupportedWebVersion: "2.24.0",
        couchDbAuthMode: "legacy",
    });
    mockCheckForUpdate.mockResolvedValue("unavailable");

    render(<WebUpdateCoordinator isTransparentRoute />);

    await waitFor(() => {
      expect(mockCheckForUpdate).toHaveBeenCalledTimes(1);
    });
    expect(
      screen.queryByRole("heading", { name: /Update required/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it.each(["capacitor", "electron"] as const)(
    "does not poll or enforce web updates in the %s shell",
    async (surface) => {
      mockGetPlatformCapabilities.mockReturnValue(
        platformCapabilities.resolvePlatformCapabilities(surface),
      );
      mockGetServerVersionInfo.mockResolvedValue({
        version: "99.0.0",
        minSupportedWebVersion: "99.0.0",
        couchDbAuthMode: "legacy",
      });

      const intervalSpy = jest.spyOn(window, "setInterval");
      const { container } = render(<WebUpdateCoordinator isTransparentRoute={false} />);

      expect(container).toBeEmptyDOMElement();
      expect(mockGetServerVersionInfo).not.toHaveBeenCalled();
      expect(mockCheckForUpdate).not.toHaveBeenCalled();
      expect(mockReloadPage).not.toHaveBeenCalled();
      expect(intervalSpy).not.toHaveBeenCalled();
      intervalSpy.mockRestore();
    },
  );
});
