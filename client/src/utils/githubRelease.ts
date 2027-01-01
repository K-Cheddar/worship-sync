/**
 * Utility functions for GitHub Releases
 */

import { getApiUrl, isElectron } from "./environment";

// Get repository info from environment or use defaults
const GITHUB_REPO_OWNER = import.meta.env.VITE_GITHUB_REPO_OWNER || "K-Cheddar";
const GITHUB_REPO_NAME =
  import.meta.env.VITE_GITHUB_REPO_NAME || "worship-sync";

const latestReleaseApiUrl = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/latest`;

type GitHubReleaseLatest = {
  assets?: Array<{ name: string; browser_download_url: string }>;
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

const expectedAndroidReleaseCertificateSha256 =
  import.meta.env.VITE_ANDROID_RELEASE_CERT_SHA256 || "";
const androidReleaseCacheMs = 15 * 60 * 1000;
let androidReleaseCache: { expiresAt: number; result: AndroidReleaseInfo } | null = null;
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

/** Validate the public backend response again before showing or opening an APK. */
export const validateAndroidReleaseLookup = (
  payload: unknown,
  expectedCertificateFingerprint = expectedAndroidReleaseCertificateSha256,
): AndroidReleaseLookup => {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return { status: "unavailable" };
  const response = payload as Record<string, unknown>;
  if (response.status === "none") return { status: "none" };
  if (response.status === "unavailable") return { status: "unavailable" };
  if (response.status !== "available" || !response.release || typeof response.release !== "object" || Array.isArray(response.release)) {
    return { status: "unavailable" };
  }

  const release = response.release as Record<string, unknown>;
  const parsedVersion = typeof release.versionName === "string"
    ? parseAndroidReleaseVersion(release.versionName)
    : null;
  const sha256 = normalizeSha256(release.sha256);
  const signingCertificateSha256 = normalizeCertificateFingerprint(release.signingCertificateSha256);
  const expectedCertificate = normalizeCertificateFingerprint(expectedCertificateFingerprint);
  if (
    !parsedVersion ||
    release.versionCode !== parsedVersion.versionCode ||
    !sha256 ||
    !signingCertificateSha256 ||
    !expectedCertificate ||
    signingCertificateSha256 !== expectedCertificate
  ) return { status: "unavailable" };

  const expectedApkUrl = `https://github.com/K-Cheddar/worship-sync/releases/download/v${parsedVersion.versionName}/WorshipSync-Android-${parsedVersion.versionName}.apk`;
  if (!isExpectedAssetUrl(release.apkUrl, expectedApkUrl)) return { status: "unavailable" };

  return {
    status: "available",
    release: {
      versionName: parsedVersion.versionName,
      versionCode: parsedVersion.versionCode,
      apkUrl: expectedApkUrl,
      sha256,
      signingCertificateSha256,
    },
  };
};

/** Compare the native versionCode with a published APK; never recommend a downgrade. */
export const isAndroidUpdateAvailable = (
  installedVersionCode: number,
  release: AndroidReleaseInfo,
): boolean => Number.isSafeInteger(installedVersionCode) && release.versionCode > installedVersionCode;

/** Android lookup is served by the backend so browsers and WebViews avoid GitHub asset CORS redirects. */
export const fetchLatestAndroidRelease = async (): Promise<AndroidReleaseLookup> => {
  if (androidReleaseCache && androidReleaseCache.expiresAt > Date.now()) {
    return { status: "available", release: androidReleaseCache.result };
  }
  if (androidReleaseRequest) return androidReleaseRequest;
  androidReleaseRequest = (async () => {
    try {
      const response = await fetch(getApiUrl("api/releases/android/latest"));
      if (!response.ok) return { status: "unavailable" } as const;
      const result = validateAndroidReleaseLookup(await response.json());
      if (result.status === "available") {
        androidReleaseCache = { expiresAt: Date.now() + androidReleaseCacheMs, result: result.release };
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
