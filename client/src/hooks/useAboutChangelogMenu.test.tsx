import { renderHook } from "@testing-library/react";
import { useAboutChangelogMenu } from "./useAboutChangelogMenu";
import * as platformCapabilities from "../utils/platformCapabilities";
import * as versionUtils from "../utils/versionUtils";

describe("useAboutChangelogMenu", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("keeps About and What's New while avoiding web release polling on native", () => {
    jest.spyOn(platformCapabilities, "getPlatformCapabilities").mockReturnValue(
      platformCapabilities.resolvePlatformCapabilities("capacitor"),
    );
    const getServerVersion = jest.spyOn(versionUtils, "getServerVersion");

    const { result } = renderHook(() => useAboutChangelogMenu());

    expect(result.current.aboutChangelogMenuItems).toHaveLength(2);
    expect(result.current.aboutChangelogMenuItems[0].element).toBeDefined();
    expect(result.current.aboutChangelogMenuItems[1].element).toBeDefined();
    expect(result.current.updateReadyVersion).toBe("");
    expect(getServerVersion).not.toHaveBeenCalled();
  });
});
