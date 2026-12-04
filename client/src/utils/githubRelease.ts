/**
 * Utility functions for GitHub Releases
 */

import { isElectron } from "./environment";

// Get repository info from environment or use defaults
const GITHUB_REPO_OWNER = import.meta.env.VITE_GITHUB_REPO_OWNER || "K-Cheddar";
const GITHUB_REPO_NAME =
  import.meta.env.VITE_GITHUB_REPO_NAME || "worship-sync";

const latestReleaseApiUrl = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/latest`;

type GitHubReleaseLatest = {
  assets?: Array<{ name: string; browser_download_url: string }>;
};

type GitHubReleaseSummary = {
  tag_name?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: GitHubReleaseAsset[];
};

type GitHubReleaseAsset = {
  id?: number;
  name?: string;
  url?: string;
  browser_download_url?: string;
};

export type AndroidReleaseInfo = {
  versionName: string;
  versionCode: number;
  apkUrl: string;
  sha256: string;
  signingCertificateSha256: string;
};

export type AndroidReleaseLookup =
  | { status: "available"; release: AndroidReleaseInfo }
  | { status: "none" }
  | { status: "unavailable" };

const androidReleasesApiUrl = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases?per_page=100`;
const androidReleaseAssetsApiRoot = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/assets`;
const androidReleaseDownloadRoot = `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/download`;
const expectedAndroidReleaseCertificateSha256 =
  import.meta.env.VITE_ANDROID_RELEASE_CERT_SHA256 || "";
const expectedAndroidReleaseAuthMode =
  import.meta.env.VITE_COUCHDB_AUTH_MODE || "";
const androidReleaseCacheMs = 15 * 60 * 1000;
let androidReleaseCache: { expiresAt: number; result: AndroidReleaseLookup } | null = null;
let androidReleaseRequest: Promise<AndroidReleaseLookup> | null = null;

const parseAndroidReleaseVersion = (value: string): { versionName: string; versionCode: number } | null => {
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

type AndroidReleaseCandidate = {
  tag: string;
  versionName: string;
  versionCode: number;
  metadata: GitHubReleaseAsset;
  checksum: GitHubReleaseAsset;
  apkUrl: string;
  apkName: string;
};

const normalizeSha256 = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return /^[a-f\d]{64}$/i.test(normalized) ? normalized.toLowerCase() : null;
};

const normalizeCertificateFingerprint = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const fingerprint = value.trim();
  if (!/^(?:[a-f\d]{64}|(?:[a-f\d]{2}:){31}[a-f\d]{2})$/i.test(fingerprint)) return null;
  return fingerprint.replace(/:/g, "").toLowerCase();
};

const isExpectedAssetUrl = (value: unknown, expected: string): boolean => {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.href === expected && !url.username && !url.password;
  } catch {
    return false;
  }
};

const isReleaseAssetApiUrl = (asset: GitHubReleaseAsset): boolean =>
  Number.isSafeInteger(asset.id) && (asset.id ?? 0) > 0 &&
  isExpectedAssetUrl(asset.url, `${androidReleaseAssetsApiRoot}/${asset.id}`);

const readAndroidReleaseAssetText = async (
  asset: GitHubReleaseAsset,
): Promise<string | null> => {
  if (!isReleaseAssetApiUrl(asset)) return null;
  try {
    const response = await fetch(asset.url!, {
      headers: { Accept: "application/octet-stream" },
    });
    if (!response.ok) return null;
    const contentLength = Number(response.headers.get("Content-Length"));
    if (Number.isFinite(contentLength) && contentLength > 16_384) return null;
    if (!response.body) {
      const text = await response.text();
      return text.length <= 16_384 ? text : null;
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16_384) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      body.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return null;
  }
};

const collectAndroidReleaseCandidates = (
  releases: unknown,
): AndroidReleaseCandidate[] | null => {
  if (!Array.isArray(releases)) return null;
  const candidates: AndroidReleaseCandidate[] = [];
  for (const value of releases as GitHubReleaseSummary[]) {
    if (value.draft !== false || value.prerelease !== false || !value.tag_name) continue;
    const parsed = parseAndroidReleaseVersion(value.tag_name.replace(/^v/, ""));
    if (!parsed || value.tag_name !== `v${parsed.versionName}`) continue;
    const baseName = `WorshipSync-Android-${parsed.versionName}`;
    const assets = Array.isArray(value.assets) ? value.assets : [];
    const apk = assets.find((asset) => asset.name === `${baseName}.apk`);
    const metadata = assets.find((asset) => asset.name === `${baseName}.json`);
    const checksum = assets.find((asset) => asset.name === `${baseName}.apk.sha256`);
    const apkUrl = `${androidReleaseDownloadRoot}/${value.tag_name}/${baseName}.apk`;
    if (
      !apk || !metadata || !checksum ||
      !isExpectedAssetUrl(apk.browser_download_url, apkUrl) ||
      !isExpectedAssetUrl(metadata.browser_download_url, `${androidReleaseDownloadRoot}/${value.tag_name}/${baseName}.json`) ||
      !isExpectedAssetUrl(checksum.browser_download_url, `${androidReleaseDownloadRoot}/${value.tag_name}/${baseName}.apk.sha256`) ||
      !isReleaseAssetApiUrl(metadata) ||
      !isReleaseAssetApiUrl(checksum)
    ) {
      continue;
    }
    candidates.push({
      tag: value.tag_name,
      versionName: parsed.versionName,
      versionCode: parsed.versionCode,
      metadata,
      checksum,
      apkUrl,
      apkName: `${baseName}.apk`,
    });
  }
  candidates.sort((left, right) => right.versionCode - left.versionCode);
  return candidates;
};

const verifyAndroidReleaseSidecars = (
  candidate: AndroidReleaseCandidate,
  metadataText: string,
  checksumText: string,
  expectedCertificateFingerprint: string,
  expectedAuthMode: string,
): AndroidReleaseInfo | null => {
  let metadata: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(metadataText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    metadata = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  const sha256 = normalizeSha256(metadata.sha256);
  const signingCertificateSha256 = normalizeCertificateFingerprint(metadata.signingCertificateSha256);
  const checksum = checksumText.trim().match(/^([a-f\d]{64})\s+\*?([^\s]+)$/i);
  const expectedCertificate = normalizeCertificateFingerprint(expectedCertificateFingerprint);
  if (
    metadata.schemaVersion !== 2 ||
    metadata.channel !== "official" ||
    metadata.applicationId !== "net.worshipsync.app" ||
    metadata.versionName !== candidate.versionName ||
    metadata.versionCode !== candidate.versionCode ||
    metadata.minSdkVersion !== 24 ||
    !Array.isArray(metadata.abis) ||
    !metadata.abis.includes("arm64-v8a") ||
    metadata.apk !== candidate.apkName ||
    metadata.downloadOrigin !== "https://github.com" ||
    (metadata.couchDbAuthMode !== "legacy" && metadata.couchDbAuthMode !== "scoped") ||
    (expectedAuthMode && metadata.couchDbAuthMode !== expectedAuthMode) ||
    !sha256 ||
    !signingCertificateSha256 ||
    !expectedCertificate ||
    signingCertificateSha256 !== expectedCertificate ||
    !checksum ||
    checksum[1].toLowerCase() !== sha256 ||
    checksum[2] !== candidate.apkName
  ) {
    return null;
  }

  return {
    versionName: candidate.versionName,
    versionCode: candidate.versionCode,
    apkUrl: candidate.apkUrl,
    sha256,
    signingCertificateSha256,
  };
};

/** Validates release metadata and checksum sidecars without downloading APK bytes. */
export const parseLatestAndroidReleaseList = async (
  releases: unknown,
  options: {
    loadAssetText?: (asset: GitHubReleaseAsset) => Promise<string | null>;
    expectedCertificateFingerprint?: string;
    expectedAuthMode?: string;
  } = {},
): Promise<AndroidReleaseLookup> => {
  const candidates = collectAndroidReleaseCandidates(releases);
  if (!candidates) return { status: "unavailable" };
  const loadAssetText = options.loadAssetText ?? readAndroidReleaseAssetText;
  let unavailable = false;
  for (const candidate of candidates) {
    const [metadataText, checksumText] = await Promise.all([
      loadAssetText(candidate.metadata),
      loadAssetText(candidate.checksum),
    ]);
    if (metadataText === null || checksumText === null) {
      unavailable = true;
      continue;
    }
    const release = verifyAndroidReleaseSidecars(
      candidate,
      metadataText,
      checksumText,
      options.expectedCertificateFingerprint ?? expectedAndroidReleaseCertificateSha256,
      options.expectedAuthMode ?? expectedAndroidReleaseAuthMode,
    );
    if (release) return { status: "available", release };
  }
  return unavailable ? { status: "unavailable" } : { status: "none" };
};

/** Compare the native versionCode with a published APK; never recommend a downgrade. */
export const isAndroidUpdateAvailable = (
  installedVersionCode: number,
  release: AndroidReleaseInfo,
): boolean => Number.isSafeInteger(installedVersionCode) && release.versionCode > installedVersionCode;

/** Public repository release lookup, cached briefly to avoid repeated polling and GitHub API traffic. */
export const fetchLatestAndroidRelease = async (): Promise<AndroidReleaseLookup> => {
  if (androidReleaseCache && androidReleaseCache.expiresAt > Date.now()) {
    return androidReleaseCache.result;
  }
  if (androidReleaseRequest) return androidReleaseRequest;
  androidReleaseRequest = (async () => {
    try {
      const response = await fetch(androidReleasesApiUrl, {
        headers: { Accept: "application/vnd.github+json" },
      });
      if (!response.ok) return { status: "unavailable" } as const;
      const result = await parseLatestAndroidReleaseList(await response.json());
      if (result.status !== "unavailable") {
        androidReleaseCache = { expiresAt: Date.now() + androidReleaseCacheMs, result };
      }
      return result;
    } catch {
      return { status: "unavailable" } as const;
    } finally {
      androidReleaseRequest = null;
    }
  })();
  return androidReleaseRequest;
};

export const clearAndroidReleaseCacheForTests = (): void => {
  androidReleaseCache = null;
  androidReleaseRequest = null;
};

/**
 * Resolve the Windows NSIS installer URL for the latest GitHub release.
 * Uses the public API so the link stays correct as versions change (unlike a
 * fixed `releases/latest/download/<filename>` URL, which requires a stable asset name).
 * Falls back to null on failure; callers should use {@link getLatestReleaseUrl} as a fallback href.
 */
export const fetchLatestWindowsInstallerUrl = async (): Promise<
  string | null
> => {
  if (isElectron()) {
    return null;
  }
  try {
    const res = await fetch(latestReleaseApiUrl, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as GitHubReleaseLatest;
    const assets = data.assets ?? [];
    const setupExe = assets.find((a) =>
      /^WorshipSync-Setup-.+\.exe$/i.test(a.name),
    );
    const anyExe = assets.find((a) => a.name.endsWith(".exe"));
    const chosen = setupExe ?? anyExe;
    return chosen?.browser_download_url ?? null;
  } catch {
    return null;
  }
};

/**
 * Resolve the macOS DMG URL for the latest GitHub release (unsigned or signed).
 * Prefers `WorshipSync-Setup-<version>.dmg` to match the electron-builder `artifactName` pattern.
 */
export const fetchLatestMacInstallerUrl = async (): Promise<string | null> => {
  if (isElectron()) {
    return null;
  }
  try {
    const res = await fetch(latestReleaseApiUrl, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as GitHubReleaseLatest;
    const assets = data.assets ?? [];
    const setupDmg = assets.find((a) =>
      /^WorshipSync-Setup-.+\.dmg$/i.test(a.name),
    );
    const anyDmg = assets.find((a) => a.name.toLowerCase().endsWith(".dmg"));
    const chosen = setupDmg ?? anyDmg;
    return chosen?.browser_download_url ?? null;
  } catch {
    return null;
  }
};

/**
 * Resolve a Linux desktop artifact URL for the latest GitHub release.
 * Prefers `WorshipSync-Setup-<version>.AppImage` (portable), then any AppImage,
 * then a matching `.deb`, then any `.deb`.
 */
export const fetchLatestLinuxInstallerUrl = async (): Promise<
  string | null
> => {
  if (isElectron()) {
    return null;
  }
  try {
    const res = await fetch(latestReleaseApiUrl, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as GitHubReleaseLatest;
    const assets = data.assets ?? [];
    const setupAppImage = assets.find((a) =>
      /^WorshipSync-Setup-.+\.AppImage$/i.test(a.name),
    );
    const anyAppImage = assets.find((a) =>
      a.name.toLowerCase().endsWith(".appimage"),
    );
    const setupDeb = assets.find((a) =>
      /^WorshipSync-Setup-.+\.deb$/i.test(a.name),
    );
    const anyDeb = assets.find((a) => a.name.toLowerCase().endsWith(".deb"));
    const chosen = setupAppImage ?? anyAppImage ?? setupDeb ?? anyDeb;
    return chosen?.browser_download_url ?? null;
  } catch {
    return null;
  }
};

/**
 * Get the latest release download URL for Windows
 */
export const getWindowsDownloadUrl = (): string => {
  return getLatestReleaseUrl();
};

/**
 * Get the latest release page URL
 */
export const getLatestReleaseUrl = (): string => {
  return `https://github.com/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/latest`;
};

/**
 * Get download URL for a specific platform
 */
export const getDownloadUrl = (
  platform: "windows" | "mac" | "linux",
): string => {
  return getLatestReleaseUrl();
};
