import actualReleaseFixture from "../../../server/fixtures/android-release-v2.60.1.json";
import {
  clearAndroidReleaseCacheForTests,
  fetchLatestAndroidRelease,
  isAndroidUpdateAvailable,
  validateAndroidReleaseLookup,
  type AndroidReleaseInfo,
} from "./githubRelease";
import { getApiUrl } from "./environment";

const expectedFingerprint = actualReleaseFixture.metadata.signingCertificateSha256;
const publishedRelease: AndroidReleaseInfo = {
  versionName: actualReleaseFixture.metadata.versionName,
  versionCode: actualReleaseFixture.metadata.versionCode,
  apkUrl: "https://github.com/K-Cheddar/worship-sync/releases/download/v2.60.1/WorshipSync-Android-2.60.1.apk",
  sha256: actualReleaseFixture.metadata.sha256,
  signingCertificateSha256: expectedFingerprint,
};

describe("Android backend release lookup", () => {
  afterEach(() => {
    clearAndroidReleaseCacheForTests();
    jest.restoreAllMocks();
  });

  it("accepts the actual published v2.60.1 response with canonical APK URL and trusted signer", () => {
    expect(validateAndroidReleaseLookup({ status: "available", release: publishedRelease }, expectedFingerprint)).toEqual({
      status: "available",
      release: publishedRelease,
    });
  });

  it("fails closed for missing or mismatched fingerprints and noncanonical release responses", () => {
    expect(validateAndroidReleaseLookup({ status: "available", release: publishedRelease }, "")).toEqual({
      status: "unavailable",
    });
    expect(validateAndroidReleaseLookup({
      status: "available",
      release: { ...publishedRelease, signingCertificateSha256: "00".repeat(32) },
    }, expectedFingerprint)).toEqual({ status: "unavailable" });
    expect(validateAndroidReleaseLookup({
      status: "available",
      release: { ...publishedRelease, apkUrl: "https://example.test/app.apk" },
    }, expectedFingerprint)).toEqual({ status: "unavailable" });
    expect(validateAndroidReleaseLookup({
      status: "available",
      release: { ...publishedRelease, versionCode: 2_060_000 },
    }, expectedFingerprint)).toEqual({ status: "unavailable" });
    expect(validateAndroidReleaseLookup({ status: "none" }, expectedFingerprint)).toEqual({ status: "none" });
  });

  it("fetches only the public backend endpoint through getApiUrl and does not retain unavailable results", async () => {
    const endpoint = getApiUrl("api/releases/android/latest");
    const fetcher = jest.spyOn(global, "fetch")
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: "unavailable" }) } as Response)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ status: "none" }) } as Response);

    await expect(fetchLatestAndroidRelease()).resolves.toEqual({ status: "unavailable" });
    await expect(fetchLatestAndroidRelease()).resolves.toEqual({ status: "none" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenNthCalledWith(1, endpoint);
    expect(String(fetcher.mock.calls[0][0])).not.toContain("api.github.com");
  });

  it("keeps native versionCode comparisons monotonic", () => {
    expect(isAndroidUpdateAvailable(2_060_001, publishedRelease)).toBe(false);
    expect(isAndroidUpdateAvailable(2_060_000, publishedRelease)).toBe(true);
    expect(isAndroidUpdateAvailable(2_060_002, publishedRelease)).toBe(false);
    expect(isAndroidUpdateAvailable(Number.NaN, publishedRelease)).toBe(false);
  });
});
