import {
  isAndroidUpdateAvailable,
  parseLatestAndroidReleaseList,
  type AndroidReleaseInfo,
} from "./githubRelease";

const release = (version: string, extraAssets: Array<{ name: string; browser_download_url: string }> = []) => ({
  tag_name: `v${version}`,
  draft: false,
  prerelease: false,
  assets: [
    { name: `WorshipSync-Android-${version}.apk`, browser_download_url: `https://github.com/K-Cheddar/worship-sync/releases/download/v${version}/WorshipSync-Android-${version}.apk` },
    { name: `WorshipSync-Android-${version}.json`, browser_download_url: "https://github.com/K-Cheddar/worship-sync/releases/download/metadata" },
    { name: `WorshipSync-Android-${version}.apk.sha256`, browser_download_url: "https://github.com/K-Cheddar/worship-sync/releases/download/checksum" },
    ...extraAssets,
  ],
});

describe("Android GitHub release discovery", () => {
  it("selects the newest stable published APK with matching metadata and checksum", () => {
    const result = parseLatestAndroidReleaseList([
      release("2.54.0"),
      {
        ...release("2.56.0"),
        assets: release("2.56.0").assets.map((asset) => asset.name.endsWith(".apk")
          ? { ...asset, browser_download_url: "https://example.com/app.apk" }
          : asset),
      },
      release("2.55.0"),
      { ...release("2.57.0"), prerelease: true },
    ]);
    expect(result.status).toBe("available");
    const selectedRelease = result.status === "available" ? result.release : null;
    expect(selectedRelease).toMatchObject({
      versionName: "2.55.0",
      apkUrl: "https://github.com/K-Cheddar/worship-sync/releases/download/v2.55.0/WorshipSync-Android-2.55.0.apk",
    });
  });

  it("does not advertise a release when its verified asset trio is incomplete", () => {
    expect(parseLatestAndroidReleaseList([{
      tag_name: "v2.54.0",
      assets: [{ name: "WorshipSync-Android-2.54.0.apk", browser_download_url: "https://github.com/K-Cheddar/worship-sync/releases/download/v2.54.0/WorshipSync-Android-2.54.0.apk" }],
    }])).toEqual({ status: "none" });
    expect(parseLatestAndroidReleaseList([])).toEqual({ status: "none" });
  });

  it("offers an update only when its versionCode is higher than the installed code", () => {
    const next: AndroidReleaseInfo = { versionName: "2.55.0", versionCode: 2_055_000, apkUrl: "https://example.test/app.apk" };
    expect(isAndroidUpdateAvailable(2_054_000, next)).toBe(true);
    expect(isAndroidUpdateAvailable(2_055_000, next)).toBe(false);
    expect(isAndroidUpdateAvailable(2_056_000, next)).toBe(false);
    expect(isAndroidUpdateAvailable(Number.NaN, next)).toBe(false);
  });
});
