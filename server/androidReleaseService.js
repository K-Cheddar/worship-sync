const GITHUB_OWNER = "K-Cheddar";
const GITHUB_REPOSITORY = "worship-sync";
const GITHUB_RELEASES_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPOSITORY}/releases?per_page=100`;
const GITHUB_ASSET_API_ROOT = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPOSITORY}/releases/assets`;
const GITHUB_DOWNLOAD_ROOT = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPOSITORY}/releases/download`;
const RELEASE_CACHE_MS = 15 * 60 * 1000;
const NEGATIVE_CACHE_MS = 60 * 1000;
const FAILURE_CACHE_MS = 30 * 1000;
const MAX_FAILURE_BACKOFF_MS = 5 * 60 * 1000;
const MAX_SIDECAR_BYTES = 16_384;
const UPSTREAM_TIMEOUT_MS = 8_000;
const LOOKUP_TIMEOUT_MS = 20_000;
const MAX_ASSET_REDIRECTS = 3;
const TRUSTED_ASSET_HOSTS = new Set([
  "api.github.com",
  "github.com",
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
  "github-releases.githubusercontent.com",
]);

const unavailable = () => ({ status: "unavailable" });
const none = () => ({ status: "none" });

const normalizeSha256 = (value) => {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return /^[a-f\d]{64}$/i.test(normalized) ? normalized.toLowerCase() : null;
};

const normalizeCertificateFingerprint = (value) => {
  if (typeof value !== "string") return null;
  const fingerprint = value.trim();
  if (!/^(?:[a-f\d]{64}|(?:[a-f\d]{2}:){31}[a-f\d]{2})$/i.test(fingerprint)) return null;
  return fingerprint.replace(/:/g, "").toLowerCase();
};

const parseVersion = (value) => {
  const match = value.match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (minor > 999 || patch > 999) return null;
  const versionCode = major * 1_000_000 + minor * 1_000 + patch;
  if (!Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > 2_100_000_000) return null;
  return { versionName: `${major}.${minor}.${patch}`, versionCode };
};

const isExactHttpsUrl = (value, expected) => {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.href === expected && url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
};

const isTrustedAssetUrl = (value) => {
  try {
    const url = new URL(value);
    const allowedHost = TRUSTED_ASSET_HOSTS.has(url.hostname) ||
      /^github-production-release-asset-[a-f\d]+\.s3\.amazonaws\.com$/i.test(url.hostname);
    return url.protocol === "https:" && allowedHost && !url.username && !url.password && !url.port;
  } catch {
    return false;
  }
};

class AndroidReleaseUpstreamError extends Error {
  constructor(stage, reason, status) {
    super("Android release upstream request failed");
    this.name = "AndroidReleaseUpstreamError";
    this.stage = stage;
    this.reason = reason;
    this.status = status;
  }
}

class AndroidReleaseMetadataError extends Error {
  constructor(reason) {
    super("Android release sidecar was rejected");
    this.name = "AndroidReleaseMetadataError";
    this.reason = reason;
  }
}

const isRedirectStatus = (status) => [301, 302, 303, 307, 308].includes(status);

const createReleaseCandidate = (release) => {
  if (!release || release.draft !== false || release.prerelease !== false || typeof release.tag_name !== "string") return null;
  const parsed = parseVersion(release.tag_name.replace(/^v/, ""));
  if (!parsed || release.tag_name !== `v${parsed.versionName}`) return null;

  const baseName = `WorshipSync-Android-${parsed.versionName}`;
  const apkName = `${baseName}.apk`;
  const expectedApkUrl = `${GITHUB_DOWNLOAD_ROOT}/${release.tag_name}/${apkName}`;
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const apk = assets.find((asset) => asset?.name === apkName);
  const metadata = assets.find((asset) => asset?.name === `${baseName}.json`);
  const checksum = assets.find((asset) => asset?.name === `${apkName}.sha256`);
  const isApiAsset = (asset) => Number.isSafeInteger(asset?.id) && asset.id > 0 &&
    isExactHttpsUrl(asset.url, `${GITHUB_ASSET_API_ROOT}/${asset.id}`);

  if (
    !apk || !metadata || !checksum ||
    !isExactHttpsUrl(apk.browser_download_url, expectedApkUrl) ||
    !isExactHttpsUrl(metadata.browser_download_url, `${GITHUB_DOWNLOAD_ROOT}/${release.tag_name}/${baseName}.json`) ||
    !isExactHttpsUrl(checksum.browser_download_url, `${GITHUB_DOWNLOAD_ROOT}/${release.tag_name}/${apkName}.sha256`) ||
    !isApiAsset(metadata) || !isApiAsset(checksum)
  ) return null;

  return {
    versionName: parsed.versionName,
    versionCode: parsed.versionCode,
    metadata,
    checksum,
    apkName,
    apkUrl: expectedApkUrl,
  };
};

const validateSidecars = (candidate, metadataText, checksumText, expectedFingerprint) => {
  let metadata;
  try {
    metadata = JSON.parse(metadataText);
  } catch {
    return { reason: "malformed_json" };
  }
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return { reason: "malformed_metadata" };

  const sha256 = normalizeSha256(metadata.sha256);
  const signingCertificateSha256 = normalizeCertificateFingerprint(metadata.signingCertificateSha256);
  const expectedCertificate = normalizeCertificateFingerprint(expectedFingerprint);
  const checksum = checksumText.trim().match(/^([a-f\d]{64})\s+\*?([^\s]+)$/i);
  if (metadata.schemaVersion !== 2) return { reason: "schema_version" };
  if (metadata.channel !== "official") return { reason: "channel" };
  if (metadata.applicationId !== "net.worshipsync.app") return { reason: "application_id" };
  if (metadata.versionName !== candidate.versionName || metadata.versionCode !== candidate.versionCode) return { reason: "version" };
  if (metadata.minSdkVersion !== 24) return { reason: "minimum_sdk" };
  if (!Array.isArray(metadata.abis) || !metadata.abis.includes("arm64-v8a")) return { reason: "abi" };
  if (metadata.apk !== candidate.apkName) return { reason: "apk_filename" };
  if (metadata.downloadOrigin !== "https://github.com") return { reason: "download_origin" };
  if (metadata.couchDbAuthMode !== "legacy" && metadata.couchDbAuthMode !== "scoped") return { reason: "couchdb_auth_mode" };
  if (!sha256) return { reason: "apk_checksum_format" };
  if (!signingCertificateSha256) return { reason: "signing_certificate_format" };
  if (!expectedCertificate) return { reason: "trusted_certificate_format" };
  if (signingCertificateSha256 !== expectedCertificate) return { reason: "signing_certificate_mismatch" };
  if (!checksum) return { reason: "checksum_sidecar_format" };
  if (checksum[1].toLowerCase() !== sha256) return { reason: "checksum_mismatch" };
  if (checksum[2] !== candidate.apkName) return { reason: "checksum_filename" };

  return {
    release: {
      versionName: candidate.versionName,
      versionCode: candidate.versionCode,
      apkUrl: candidate.apkUrl,
      sha256,
      signingCertificateSha256,
    },
  };
};

const readBoundedText = async (response) => {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_SIDECAR_BYTES) {
    throw new AndroidReleaseMetadataError("sidecar_too_large");
  }
  if (!response.body?.getReader) throw new AndroidReleaseMetadataError("missing_sidecar_body");
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_SIDECAR_BYTES) {
        await reader.cancel();
        throw new AndroidReleaseMetadataError("sidecar_too_large");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof AndroidReleaseMetadataError) throw error;
    throw new AndroidReleaseUpstreamError("asset_body", "read_failed");
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    throw new AndroidReleaseMetadataError("sidecar_encoding");
  }
};

const makeTimeoutSignal = (timeoutMs, lookupSignal) =>
  AbortSignal.any([lookupSignal, AbortSignal.timeout(timeoutMs)]);

/**
 * Resolve and validate the fixed WorshipSync Android release without fetching
 * APK bytes. Only fixed GitHub API URLs and trusted GitHub asset redirects are
 * contacted. The caller receives no upstream URLs except the canonical APK URL.
 */
export const createAndroidReleaseService = ({
  expectedCertificateFingerprint = process.env.VITE_ANDROID_RELEASE_CERT_SHA256 ?? "",
  fetcher = globalThis.fetch,
  now = Date.now,
  cacheMs = RELEASE_CACHE_MS,
  negativeCacheMs = NEGATIVE_CACHE_MS,
  failureCacheMs = FAILURE_CACHE_MS,
  maxFailureBackoffMs = MAX_FAILURE_BACKOFF_MS,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
  lookupTimeoutMs = LOOKUP_TIMEOUT_MS,
  logger = console,
} = {}) => {
  let cache = null;
  let request = null;
  let consecutiveFailures = 0;

  const cacheResult = (result, ttl) => {
    cache = { expiresAt: now() + ttl, result };
    return result;
  };
  const cacheFailure = () => {
    consecutiveFailures += 1;
    const backoff = Math.min(
      maxFailureBackoffMs,
      failureCacheMs * 2 ** Math.min(consecutiveFailures - 1, 20),
    );
    return cacheResult(unavailable(), backoff);
  };
  const cacheNegative = (result = none()) => {
    consecutiveFailures = 0;
    return cacheResult(result, negativeCacheMs);
  };
  const cacheSuccess = (result) => {
    consecutiveFailures = 0;
    return cacheResult(result, cacheMs);
  };
  const ensureLookupActive = (lookupSignal) => {
    if (lookupSignal.aborted) {
      throw new AndroidReleaseUpstreamError("release_lookup", "timeout");
    }
  };

  const diagnose = (type, details) => {
    const method = type === "android_release_upstream_failure" ? "warn" : "info";
    logger?.[method]?.(`[android-release] ${type}`, details);
  };

  const fetchReleaseList = async (lookupSignal) => {
    let response;
    try {
      response = await fetcher(GITHUB_RELEASES_URL, {
        headers: { Accept: "application/vnd.github+json" },
        redirect: "manual",
        signal: makeTimeoutSignal(timeoutMs, lookupSignal),
      });
    } catch (error) {
      throw new AndroidReleaseUpstreamError("release_list", lookupSignal.aborted || error?.name === "TimeoutError" || error?.name === "AbortError" ? "timeout" : "network_failure");
    }
    ensureLookupActive(lookupSignal);
    if (isRedirectStatus(response.status)) throw new AndroidReleaseUpstreamError("release_list", "unexpected_redirect", response.status);
    if (!response.ok) {
      const reason = response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0"
        ? "rate_limited"
        : `http_${response.status}`;
      throw new AndroidReleaseUpstreamError("release_list", reason, response.status);
    }
    let releases;
    try {
      releases = await response.json();
    } catch {
      throw new AndroidReleaseUpstreamError("release_list", "invalid_json", response.status);
    }
    if (!Array.isArray(releases)) throw new AndroidReleaseUpstreamError("release_list", "invalid_response", response.status);
    return releases;
  };

  const fetchSidecarText = async (asset, label, lookupSignal) => {
    const stage = `${label}_sidecar`;
    let url = asset.url;
    for (let redirectCount = 0; redirectCount <= MAX_ASSET_REDIRECTS; redirectCount += 1) {
      if (!isTrustedAssetUrl(url)) throw new AndroidReleaseUpstreamError(stage, "untrusted_asset_url");
      let response;
      try {
        response = await fetcher(url, {
          headers: { Accept: "application/octet-stream" },
          redirect: "manual",
          signal: makeTimeoutSignal(timeoutMs, lookupSignal),
        });
      } catch (error) {
        throw new AndroidReleaseUpstreamError(stage, lookupSignal.aborted || error?.name === "TimeoutError" || error?.name === "AbortError" ? "timeout" : "network_failure");
      }
      ensureLookupActive(lookupSignal);
      if (!isRedirectStatus(response.status)) {
        if (!response.ok) throw new AndroidReleaseUpstreamError(stage, `http_${response.status}`, response.status);
        return readBoundedText(response);
      }
      if (redirectCount === MAX_ASSET_REDIRECTS) throw new AndroidReleaseUpstreamError(stage, "too_many_redirects", response.status);
      const location = response.headers.get("location");
      if (!location) throw new AndroidReleaseUpstreamError(stage, "redirect_without_location", response.status);
      let next;
      try {
        next = new URL(location, url).href;
      } catch {
        throw new AndroidReleaseUpstreamError(stage, "invalid_redirect", response.status);
      }
      if (!isTrustedAssetUrl(next)) throw new AndroidReleaseUpstreamError(stage, "untrusted_redirect", response.status);
      url = next;
    }
    throw new AndroidReleaseUpstreamError(stage, "too_many_redirects");
  };

  const lookup = async () => {
    if (cache && cache.expiresAt > now()) return cache.result;
    if (request) return request;
    if (!normalizeCertificateFingerprint(expectedCertificateFingerprint)) {
      diagnose("android_release_configuration_failure", { reason: "trusted_certificate_missing_or_malformed" });
      return cacheFailure();
    }

    request = (async () => {
      const lookupController = new AbortController();
      const lookupTimeout = setTimeout(() => {
        lookupController.abort(new DOMException("Android release lookup timed out", "TimeoutError"));
      }, lookupTimeoutMs);
      const lookupSignal = lookupController.signal;
      try {
        const releases = await fetchReleaseList(lookupSignal);
        ensureLookupActive(lookupSignal);
        const candidates = releases
          .map(createReleaseCandidate)
          .filter(Boolean)
          .sort((left, right) => right.versionCode - left.versionCode);
        if (candidates.length === 0) {
          return cacheSuccess(none());
        }

        for (const candidate of candidates) {
          ensureLookupActive(lookupSignal);
          const results = await Promise.allSettled([
            fetchSidecarText(candidate.metadata, "metadata", lookupSignal),
            fetchSidecarText(candidate.checksum, "checksum", lookupSignal),
          ]);
          ensureLookupActive(lookupSignal);
          const upstreamFailure = results.find((result) => result.status === "rejected" && result.reason instanceof AndroidReleaseUpstreamError);
          if (upstreamFailure) {
            const error = upstreamFailure.reason;
            diagnose("android_release_upstream_failure", {
              stage: error.stage,
              reason: error.reason,
              ...(error.status ? { status: error.status } : {}),
            });
            return cacheFailure();
          }
          const rejectedSidecar = results.find((result) => result.status === "rejected");
          if (rejectedSidecar) {
            diagnose("android_release_metadata_rejected", {
              versionName: candidate.versionName,
              reason: rejectedSidecar.reason?.reason ?? "invalid_sidecar",
            });
            continue;
          }

          const [metadataText, checksumText] = results.map((result) => result.value);
          const verified = validateSidecars(candidate, metadataText, checksumText, expectedCertificateFingerprint);
          if (!verified.release) {
            diagnose("android_release_metadata_rejected", {
              versionName: candidate.versionName,
              reason: verified.reason,
            });
            continue;
          }
          const result = { status: "available", release: verified.release };
          return cacheSuccess(result);
        }
        return cacheNegative();
      } catch (error) {
        if (error instanceof AndroidReleaseUpstreamError) {
          diagnose("android_release_upstream_failure", {
            stage: error.stage,
            reason: error.reason,
            ...(error.status ? { status: error.status } : {}),
          });
        } else {
          diagnose("android_release_upstream_failure", { stage: "release_lookup", reason: "unexpected_failure" });
        }
        return cacheFailure();
      } finally {
        clearTimeout(lookupTimeout);
        request = null;
      }
    })();
    return request;
  };

  return {
    lookup,
    clearCacheForTests: () => {
      cache = null;
      request = null;
      consecutiveFailures = 0;
    },
  };
};

export const androidReleaseConstants = Object.freeze({
  cacheMs: RELEASE_CACHE_MS,
  negativeCacheMs: NEGATIVE_CACHE_MS,
  failureCacheMs: FAILURE_CACHE_MS,
  maxFailureBackoffMs: MAX_FAILURE_BACKOFF_MS,
  maxSidecarBytes: MAX_SIDECAR_BYTES,
  upstreamTimeoutMs: UPSTREAM_TIMEOUT_MS,
  lookupTimeoutMs: LOOKUP_TIMEOUT_MS,
  releasesUrl: GITHUB_RELEASES_URL,
});
