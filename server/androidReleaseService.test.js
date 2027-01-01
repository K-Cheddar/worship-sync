import test from "node:test";
import assert from "node:assert/strict";
import actualReleaseFixture from "./fixtures/android-release-v2.60.1.json" with { type: "json" };
import { androidReleaseConstants, createAndroidReleaseService } from "./androidReleaseService.js";

const fingerprint = actualReleaseFixture.metadata.signingCertificateSha256;
const apkSha256 = actualReleaseFixture.metadata.sha256;
const androidAssetApiRoot = "https://api.github.com/repos/K-Cheddar/worship-sync/releases/assets";
const androidDownloadRoot = "https://github.com/K-Cheddar/worship-sync/releases/download";

const response = (body, status = 200, headers = {}) => new Response(body, { status, headers });
const jsonResponse = (value, status = 200, headers = {}) => response(JSON.stringify(value), status, headers);
const clone = (value) => structuredClone(value);

const buildRelease = (version, { metadata = {}, checksum, draft = false, prerelease = false, complete = true } = {}) => {
  const base = `WorshipSync-Android-${version}`;
  const tag = `v${version}`;
  const [major, minor, patch] = version.split(".").map(Number);
  const currentSha = metadata.sha256 ?? apkSha256;
  const releaseMetadata = {
    schemaVersion: 2,
    channel: "official",
    applicationId: "net.worshipsync.app",
    versionName: version,
    versionCode: major * 1_000_000 + minor * 1_000 + patch,
    minSdkVersion: 24,
    abis: ["arm64-v8a"],
    apk: `${base}.apk`,
    sha256: currentSha,
    signingCertificateSha256: fingerprint,
    couchDbAuthMode: "legacy",
    downloadOrigin: "https://github.com",
    ...metadata,
  };
  const releaseAssets = [
    {
      id: 7301,
      name: `${base}.apk`,
      url: `${androidAssetApiRoot}/7301`,
      browser_download_url: `${androidDownloadRoot}/${tag}/${base}.apk`,
    },
    {
      id: 7302,
      name: `${base}.json`,
      url: `${androidAssetApiRoot}/7302`,
      browser_download_url: `${androidDownloadRoot}/${tag}/${base}.json`,
    },
    {
      id: 7303,
      name: `${base}.apk.sha256`,
      url: `${androidAssetApiRoot}/7303`,
      browser_download_url: `${androidDownloadRoot}/${tag}/${base}.apk.sha256`,
    },
  ];
  return {
    release: {
      tag_name: tag,
      draft,
      prerelease,
      assets: complete ? releaseAssets : releaseAssets.slice(0, 1),
    },
    sidecars: {
      7302: JSON.stringify(releaseMetadata),
      7303: checksum ?? `${currentSha}  ${base}.apk\n`,
    },
  };
};

const createReleaseFetcher = (releases, sidecars, { redirect = false, failAssetId = null } = {}) => {
  const requestedUrls = [];
  const fetcher = async (url, options) => {
    requestedUrls.push(url);
    if (url === androidReleaseConstants.releasesUrl) return jsonResponse(releases);
    const assetId = new URL(url).pathname.split("/").at(-1);
    if (assetId === String(failAssetId)) throw new Error("test network failure");
    const body = sidecars[assetId];
    if (body === undefined) return response("missing", 404);
    if (redirect) {
      return response(null, 302, {
        location: `https://release-assets.githubusercontent.com/github-production-release-asset/example/${assetId}`,
      });
    }
    assert.equal(options.headers.Accept, "application/octet-stream");
    assert.equal(options.redirect, "manual");
    assert.ok(options.signal);
    return response(body);
  };
  return { fetcher, requestedUrls };
};

const fixtureRelease = () => ({
  tag_name: actualReleaseFixture.tag_name,
  draft: actualReleaseFixture.draft,
  prerelease: actualReleaseFixture.prerelease,
  assets: actualReleaseFixture.assets.map((asset) => ({
    ...asset,
    url: `${androidAssetApiRoot}/${asset.id}`,
  })),
});

const fixtureSidecars = () => ({
  982512423: JSON.stringify(actualReleaseFixture.metadata),
  982512427: actualReleaseFixture.checksum,
});

test("discovers the actual published v2.60.1 metadata and checksum from direct GitHub asset responses", async () => {
  const { fetcher } = createReleaseFetcher([fixtureRelease()], fixtureSidecars());
  const service = createAndroidReleaseService({ expectedCertificateFingerprint: fingerprint, fetcher });

  assert.deepEqual(await service.lookup(), {
    status: "available",
    release: {
      versionName: "2.60.1",
      versionCode: 2_060_001,
      apkUrl: "https://github.com/K-Cheddar/worship-sync/releases/download/v2.60.1/WorshipSync-Android-2.60.1.apk",
      sha256: apkSha256,
      signingCertificateSha256: fingerprint,
    },
  });
});

test("discovers a release when the GitHub API redirects sidecar responses to a trusted asset host", async () => {
  const actualFetch = createReleaseFetcher([fixtureRelease()], fixtureSidecars());
  const fetcher = async (url, options) => {
    if (url.startsWith("https://release-assets.githubusercontent.com/")) {
      const assetId = new URL(url).pathname.split("/").at(-1);
      return response(fixtureSidecars()[assetId]);
    }
    return actualFetch.fetcher(url, options);
  };
  const service = createAndroidReleaseService({ expectedCertificateFingerprint: fingerprint, fetcher });

  assert.equal((await service.lookup()).status, "available");
});

test("rejects incorrect fingerprints, malformed metadata, unsupported values, and checksum mismatches", async () => {
  const actual = fixtureRelease();
  const actualSidecars = fixtureSidecars();
  const mutations = [
    ["wrong trusted fingerprint", "00".repeat(32), actual, actualSidecars],
    ["incorrect signing certificate", fingerprint, actual, {
      ...actualSidecars,
      982512423: JSON.stringify({ ...actualReleaseFixture.metadata, signingCertificateSha256: "00".repeat(32) }),
    }],
    ["malformed metadata", fingerprint, actual, { ...actualSidecars, 982512423: "{" }],
    ["checksum mismatch", fingerprint, actual, {
      ...actualSidecars,
      982512427: `${"00".repeat(32)}  WorshipSync-Android-2.60.1.apk\n`,
    }],
    ["wrong application ID", fingerprint, actual, {
      ...actualSidecars,
      982512423: JSON.stringify({ ...actualReleaseFixture.metadata, applicationId: "net.other.app" }),
    }],
    ["wrong schema", fingerprint, actual, {
      ...actualSidecars,
      982512423: JSON.stringify({ ...actualReleaseFixture.metadata, schemaVersion: 1 }),
    }],
    ["nonofficial channel", fingerprint, actual, {
      ...actualSidecars,
      982512423: JSON.stringify({ ...actualReleaseFixture.metadata, channel: "test" }),
    }],
    ["wrong version code", fingerprint, actual, {
      ...actualSidecars,
      982512423: JSON.stringify({ ...actualReleaseFixture.metadata, versionCode: 2_060_000 }),
    }],
    ["wrong minimum SDK", fingerprint, actual, {
      ...actualSidecars,
      982512423: JSON.stringify({ ...actualReleaseFixture.metadata, minSdkVersion: 23 }),
    }],
    ["missing ARM64 support", fingerprint, actual, {
      ...actualSidecars,
      982512423: JSON.stringify({ ...actualReleaseFixture.metadata, abis: ["armeabi-v7a"] }),
    }],
    ["wrong APK name and download origin", fingerprint, actual, {
      ...actualSidecars,
      982512423: JSON.stringify({ ...actualReleaseFixture.metadata, apk: "other.apk", downloadOrigin: "https://example.test" }),
    }],
    ["unsupported auth mode", fingerprint, actual, {
      ...actualSidecars,
      982512423: JSON.stringify({ ...actualReleaseFixture.metadata, couchDbAuthMode: "unknown" }),
    }],
  ];

  for (const [name, trustedFingerprint, release, sidecars] of mutations) {
    const { fetcher } = createReleaseFetcher([release], sidecars);
    const service = createAndroidReleaseService({ expectedCertificateFingerprint: trustedFingerprint, fetcher });
    assert.deepEqual(await service.lookup(), { status: "none" }, name);
  }

  const { fetcher: malformedFingerprintFetcher } = createReleaseFetcher([actual], actualSidecars);
  const malformedFingerprintService = createAndroidReleaseService({
    expectedCertificateFingerprint: "not-a-fingerprint",
    fetcher: malformedFingerprintFetcher,
  });
  assert.deepEqual(await malformedFingerprintService.lookup(), { status: "unavailable" });
});

test("rejects malformed versions, noncanonical release asset URLs, and incomplete assets", async () => {
  const malformedVersion = buildRelease("2.60.1").release;
  malformedVersion.tag_name = "v02.60.1";
  const untrustedUrl = buildRelease("2.60.1").release;
  untrustedUrl.assets[0].browser_download_url = "https://example.test/WorshipSync-Android-2.60.1.apk";
  const incomplete = buildRelease("2.60.1", { complete: false }).release;
  const untrustedApiAsset = buildRelease("2.60.1").release;
  untrustedApiAsset.assets[1].url = "https://api.github.com/repos/attacker/repo/releases/assets/7302";
  const { fetcher } = createReleaseFetcher([
    malformedVersion,
    untrustedUrl,
    untrustedApiAsset,
    incomplete,
    { ...fixtureRelease(), draft: true },
    { ...fixtureRelease(), prerelease: true },
  ], fixtureSidecars());
  const service = createAndroidReleaseService({ expectedCertificateFingerprint: fingerprint, fetcher });

  assert.deepEqual(await service.lookup(), { status: "none" });
});

test("does not follow an untrusted asset redirect and never fetches its destination", async () => {
  const actual = createReleaseFetcher([fixtureRelease()], fixtureSidecars());
  const requestedUrls = [];
  const fetcher = async (url, options) => {
    requestedUrls.push(url);
    if (url === androidReleaseConstants.releasesUrl) return jsonResponse([fixtureRelease()]);
    return response(null, 302, { location: "https://attacker.invalid/metadata.json" });
  };
  const service = createAndroidReleaseService({ expectedCertificateFingerprint: fingerprint, fetcher });

  assert.deepEqual(await service.lookup(), { status: "unavailable" });
  assert.ok(requestedUrls.every((url) => !url.includes("attacker.invalid")));
  assert.equal(actual.requestedUrls.length, 0);
});

test("times out and caches rate limits and network failures briefly before recovery", async () => {
  const timeoutService = createAndroidReleaseService({
    expectedCertificateFingerprint: fingerprint,
    timeoutMs: 5,
    fetcher: (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }),
    logger: { warn: () => {}, info: () => {} },
  });
  assert.deepEqual(await timeoutService.lookup(), { status: "unavailable" });

  for (const failure of [
    () => response("rate limited", 403, { "x-ratelimit-remaining": "0" }),
    () => { throw new Error("network unavailable"); },
  ]) {
    let shouldFail = true;
    let currentTime = 100;
    let listRequests = 0;
    const valid = createReleaseFetcher([fixtureRelease()], fixtureSidecars());
    const fetcher = async (url, options) => {
      if (url === androidReleaseConstants.releasesUrl) listRequests += 1;
      if (url === androidReleaseConstants.releasesUrl && shouldFail) {
        shouldFail = false;
        return failure();
      }
      return valid.fetcher(url, options);
    };
    const service = createAndroidReleaseService({
      expectedCertificateFingerprint: fingerprint,
      fetcher,
      now: () => currentTime,
      logger: { warn: () => {}, info: () => {} },
    });
    assert.deepEqual(await service.lookup(), { status: "unavailable" });
    assert.deepEqual(await service.lookup(), { status: "unavailable" });
    assert.equal(listRequests, 1);
    currentTime += androidReleaseConstants.failureCacheMs;
    assert.equal((await service.lookup()).status, "available");
    assert.equal(listRequests, 2);
  }
});

test("bounds the complete release lookup deadline across sidecar requests", async () => {
  const service = createAndroidReleaseService({
    expectedCertificateFingerprint: fingerprint,
    timeoutMs: 1_000,
    lookupTimeoutMs: 20,
    fetcher: async (url, { signal }) => {
      if (url === androidReleaseConstants.releasesUrl) return jsonResponse([fixtureRelease()]);
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    },
    logger: { warn: () => {}, info: () => {} },
  });

  const startedAt = Date.now();
  assert.deepEqual(await service.lookup(), { status: "unavailable" });
  assert.ok(Date.now() - startedAt < 500, "the lookup should honor its overall deadline");
});

test("caches verified results for fifteen minutes and deduplicates concurrent lookups", async () => {
  let currentTime = 100;
  let listRequests = 0;
  const valid = createReleaseFetcher([fixtureRelease()], fixtureSidecars());
  const fetcher = async (url, options) => {
    if (url === androidReleaseConstants.releasesUrl) listRequests += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return valid.fetcher(url, options);
  };
  const service = createAndroidReleaseService({
    expectedCertificateFingerprint: fingerprint,
    fetcher,
    now: () => currentTime,
  });

  const [first, concurrent] = await Promise.all([service.lookup(), service.lookup()]);
  assert.equal(first.status, "available");
  assert.deepEqual(concurrent, first);
  assert.equal(listRequests, 1);
  await service.lookup();
  assert.equal(listRequests, 1);
  currentTime += androidReleaseConstants.cacheMs + 1;
  await service.lookup();
  assert.equal(listRequests, 2);
});

test("backs off repeated upstream failures and short-caches invalid metadata", async () => {
  let listRequests = 0;
  let failuresRemaining = 2;
  let currentTime = 100;
  const valid = createReleaseFetcher([fixtureRelease()], fixtureSidecars());
  const fetcher = async (url, options) => {
    if (url === androidReleaseConstants.releasesUrl) {
      listRequests += 1;
      if (failuresRemaining > 0) {
        failuresRemaining -= 1;
        throw new Error("temporary network error");
      }
    }
    return valid.fetcher(url, options);
  };
  const service = createAndroidReleaseService({
    expectedCertificateFingerprint: fingerprint,
    fetcher,
    now: () => currentTime,
    logger: { warn: () => {}, info: () => {} },
  });
  assert.equal((await service.lookup()).status, "unavailable");
  assert.equal((await service.lookup()).status, "unavailable");
  assert.equal(listRequests, 1);
  currentTime += androidReleaseConstants.failureCacheMs;
  assert.equal((await service.lookup()).status, "unavailable");
  assert.equal((await service.lookup()).status, "unavailable");
  assert.equal(listRequests, 2);
  currentTime += androidReleaseConstants.failureCacheMs * 2;
  assert.equal((await service.lookup()).status, "available");
  assert.equal(listRequests, 3);

  const invalid = createReleaseFetcher([fixtureRelease()], {
    ...fixtureSidecars(),
    982512423: "not json",
  });
  const invalidService = createAndroidReleaseService({
    expectedCertificateFingerprint: fingerprint,
    fetcher: invalid.fetcher,
    now: () => currentTime,
    logger: { warn: () => {}, info: () => {} },
  });
  assert.deepEqual(await invalidService.lookup(), { status: "none" });
  assert.equal((await invalidService.lookup()).status, "none");
  assert.equal(invalid.requestedUrls.filter((url) => url === androidReleaseConstants.releasesUrl).length, 1);
  currentTime += androidReleaseConstants.negativeCacheMs;
  assert.equal((await invalidService.lookup()).status, "none");
  assert.equal(invalid.requestedUrls.filter((url) => url === androidReleaseConstants.releasesUrl).length, 2);
});

test("caps exponential failure caching at the configured maximum backoff", async () => {
  let currentTime = 100;
  let listRequests = 0;
  const service = createAndroidReleaseService({
    expectedCertificateFingerprint: fingerprint,
    now: () => currentTime,
    fetcher: async () => {
      listRequests += 1;
      return response("upstream unavailable", 503);
    },
    logger: { warn: () => {}, info: () => {} },
  });

  let nextBackoff = androidReleaseConstants.failureCacheMs;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    assert.deepEqual(await service.lookup(), { status: "unavailable" });
    const requestCount = listRequests;
    assert.deepEqual(await service.lookup(), { status: "unavailable" });
    assert.equal(listRequests, requestCount);
    currentTime += nextBackoff;
    nextBackoff = Math.min(nextBackoff * 2, androidReleaseConstants.maxFailureBackoffMs);
  }
  assert.equal(listRequests, 6);
});

test("emits sanitized diagnostics that distinguish GitHub failures from metadata rejection", async () => {
  const diagnostics = [];
  const logger = {
    warn: (message, details) => diagnostics.push({ message, details }),
    info: (message, details) => diagnostics.push({ message, details }),
  };
  const limitedService = createAndroidReleaseService({
    expectedCertificateFingerprint: fingerprint,
    fetcher: async () => response("limited", 403, { "x-ratelimit-remaining": "0" }),
    logger,
  });
  await limitedService.lookup();
  const invalid = createReleaseFetcher([fixtureRelease()], {
    ...fixtureSidecars(),
    982512423: "{",
  });
  const rejectedService = createAndroidReleaseService({
    expectedCertificateFingerprint: fingerprint,
    fetcher: invalid.fetcher,
    logger,
  });
  await rejectedService.lookup();

  assert.ok(diagnostics.some(({ message, details }) => message.includes("upstream_failure") && details.reason === "rate_limited"));
  assert.ok(diagnostics.some(({ message, details }) => message.includes("metadata_rejected") && details.reason === "malformed_json"));
  assert.ok(diagnostics.every(({ message }) => !message.includes("https://") && !message.includes("token")));
});

