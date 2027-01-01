import {
  isAndroidUpdateAvailable,
  parseLatestAndroidReleaseList,
  readAndroidReleaseAssetText,
  type AndroidReleaseInfo,
} from "./githubRelease";

const certificateFingerprint = "a1".repeat(32);
const apkSha256 = "b2".repeat(32);

const release = (version: string, extraAssets: Array<Record<string, unknown>> = []) => {
  const base = `WorshipSync-Android-${version}`;
  const tag = `v${version}`;
  const asset = (id: number, name: string) => ({
    id,
    name,
    url: `https://api.github.com/repos/K-Cheddar/worship-sync/releases/assets/${id}`,
    browser_download_url: `https://github.com/K-Cheddar/worship-sync/releases/download/${tag}/${name}`,
  });
  return {
    tag_name: tag,
    draft: false,
    prerelease: false,
    assets: [
      asset(100, `${base}.apk`),
      asset(101, `${base}.json`),
      asset(102, `${base}.apk.sha256`),
      ...extraAssets,
    ],
  };
};

const buildSidecars = (version: string) => {
  const [major, minor, patch] = version.split(".").map(Number);
  const versionCode = major * 1_000_000 + minor * 1_000 + patch;
  const apk = `WorshipSync-Android-${version}.apk`;
  return {
    metadata: JSON.stringify({
      schemaVersion: 2,
      channel: "official",
      applicationId: "net.worshipsync.app",
      versionName: version,
      versionCode,
      minSdkVersion: 24,
      abis: ["arm64-v8a"],
      apk,
      sha256: apkSha256,
      signingCertificateSha256: certificateFingerprint,
      couchDbAuthMode: "legacy",
      downloadOrigin: "https://github.com",
    }),
    checksum: `${apkSha256}  ${apk}\n`,
  };
};

const loadSidecar = async (asset: { name?: string }) => {
  const version = asset.name?.match(/WorshipSync-Android-(\d+\.\d+\.\d+)/)?.[1];
  if (!version) return null;
  const sidecars = buildSidecars(version);
  return asset.name?.endsWith(".json") ? sidecars.metadata : sidecars.checksum;
};

const verification = {
  loadAssetText: loadSidecar,
  expectedCertificateFingerprint: certificateFingerprint,
};

describe("Android GitHub release discovery", () => {
  it("recognizes the currently published v2.60.0 APK and exact sidecar asset names", async () => {
    const result = await parseLatestAndroidReleaseList([release("2.60.0")], verification);

    expect(result).toEqual({
      status: "available",
      release: {
        versionName: "2.60.0",
        versionCode: 2_060_000,
        apkUrl: "https://github.com/K-Cheddar/worship-sync/releases/download/v2.60.0/WorshipSync-Android-2.60.0.apk",
        sha256: apkSha256,
        signingCertificateSha256: certificateFingerprint,
      },
    });
  });

  it("reads small GitHub release sidecars through the octet-stream asset endpoint", async () => {
    const asset = release("2.60.0").assets[1];
    const body = buildSidecars("2.60.0").metadata;
    const fetcher = jest.fn().mockResolvedValue({
      ok: true,
      headers: { get: () => null },
      body: null,
      text: async () => body,
    });

    await expect(readAndroidReleaseAssetText(asset, fetcher)).resolves.toBe(body);
    expect(fetcher).toHaveBeenCalledWith(asset.url, {
      headers: { Accept: "application/octet-stream" },
    });
  });

  it("selects the newest stable release after validating its metadata and checksum", async () => {
    const wrongOrigin = release("2.56.0");
    wrongOrigin.assets[0].browser_download_url = "https://example.com/app.apk";
    const result = await parseLatestAndroidReleaseList([
      release("2.54.0"),
      wrongOrigin,
      release("2.55.0"),
      { ...release("2.57.0"), prerelease: true },
    ], verification);

    expect(result).toEqual({
      status: "available",
      release: {
        versionName: "2.55.0",
        versionCode: 2_055_000,
        apkUrl: "https://github.com/K-Cheddar/worship-sync/releases/download/v2.55.0/WorshipSync-Android-2.55.0.apk",
        sha256: apkSha256,
        signingCertificateSha256: certificateFingerprint,
      },
    });
  });

  it("rejects inconsistent application, channel, version, filename, mode, signer, and checksum data", async () => {
    const mutations = [
      { applicationId: "net.other.app" },
      { channel: "test" },
      { versionName: "2.53.9" },
      { apk: "other.apk" },
      { couchDbAuthMode: "unsupported" },
      { signingCertificateSha256: "c3".repeat(32) },
      { signingCertificateSha256: `zz${certificateFingerprint}` },
      { sha256: "d4".repeat(32) },
      { sha256: `zz${apkSha256}` },
    ];

    for (const mutation of mutations) {
      const value = release("2.54.0");
      const metadata = buildSidecars("2.54.0");
      const parsedMetadata = { ...JSON.parse(metadata.metadata), ...mutation };
      const result = await parseLatestAndroidReleaseList([value], {
        ...verification,
        loadAssetText: async (asset) => asset.name?.endsWith(".json")
          ? JSON.stringify(parsedMetadata)
          : metadata.checksum,
      });
      expect(result).toEqual({ status: "none" });
    }

    await expect(parseLatestAndroidReleaseList([release("2.54.0")], {
      ...verification,
      loadAssetText: async (asset) => asset.name?.endsWith(".json")
        ? buildSidecars("2.54.0").metadata
        : `${"c3".repeat(32)}  WorshipSync-Android-2.54.0.apk\n`,
    })).resolves.toEqual({ status: "none" });
  });

  it("accepts an officially signed scoped-mode update for a legacy-mode installation", async () => {
    const metadata = JSON.parse(buildSidecars("2.55.0").metadata);
    metadata.couchDbAuthMode = "scoped";
    const sidecars = buildSidecars("2.55.0");
    const result = await parseLatestAndroidReleaseList([release("2.55.0")], {
      expectedCertificateFingerprint: certificateFingerprint,
      loadAssetText: async (asset) => asset.name?.endsWith(".json")
        ? JSON.stringify(metadata)
        : sidecars.checksum,
    });

    expect(result).toEqual({
      status: "available",
      release: {
        versionName: "2.55.0",
        versionCode: 2_055_000,
        apkUrl: "https://github.com/K-Cheddar/worship-sync/releases/download/v2.55.0/WorshipSync-Android-2.55.0.apk",
        sha256: apkSha256,
        signingCertificateSha256: certificateFingerprint,
      },
    });
  });

  it("does not advertise releases with incomplete assets or an unavailable sidecar lookup", async () => {
    expect(await parseLatestAndroidReleaseList([{
      tag_name: "v2.54.0",
      draft: false,
      prerelease: false,
      assets: [release("2.54.0").assets[0]],
    }], verification)).toEqual({ status: "none" });
    expect(await parseLatestAndroidReleaseList([release("2.54.0")], {
      ...verification,
      loadAssetText: async () => null,
    })).toEqual({ status: "unavailable" });
    expect(await parseLatestAndroidReleaseList("offline", verification)).toEqual({ status: "unavailable" });
  });

  it("does not advertise official APKs without a trusted official signing fingerprint", async () => {
    const loadAssetText = jest.fn(loadSidecar);
    expect(await parseLatestAndroidReleaseList([release("2.54.0")], {
      loadAssetText,
      expectedCertificateFingerprint: "",
    })).toEqual({ status: "none" });
    expect(loadAssetText).not.toHaveBeenCalled();
  });

  it("offers an update only when its versionCode is higher than the installed code", () => {
    const next: AndroidReleaseInfo = {
      versionName: "2.55.0",
      versionCode: 2_055_000,
      apkUrl: "https://example.test/app.apk",
      sha256: apkSha256,
      signingCertificateSha256: certificateFingerprint,
    };
    expect(isAndroidUpdateAvailable(2_054_000, next)).toBe(true);
    expect(isAndroidUpdateAvailable(2_055_000, next)).toBe(false);
    expect(isAndroidUpdateAvailable(2_056_000, next)).toBe(false);
    expect(isAndroidUpdateAvailable(Number.NaN, next)).toBe(false);
  });
});
