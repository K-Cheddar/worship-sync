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
  assets?: Array<{ name?: string; browser_download_url?: string }>;
};

export type AndroidReleaseInfo = {
  versionName: string;
  versionCode: number;
  apkUrl: string;
};

export type AndroidReleaseLookup =
  | { status: "available"; release: AndroidReleaseInfo }
  | { status: "none" }
  | { status: "unavailable" };

const androidReleasesApiUrl = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases?per_page=100`;
const androidReleaseCacheMs = 15 * 60 * 1000;
let androidReleaseCache: { expiresAt: number; result: AndroidReleaseLookup } | null = null;
let androidReleaseRequest: Promise<AndroidReleaseLookup> | null = null;

const parseAndroidReleaseVersion = (value: string): AndroidReleaseInfo | null => {
  const match = value.match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (minor > 999 || patch > 999) return null;
  const versionCode = major * 1_000_000 + minor * 1_000 + patch;
  if (!Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > 2_100_000_000) return null;
  return { versionName: `${major}.${minor}.${patch}`, versionCode, apkUrl: "" };
};

/** Finds the newest stable release that contains all verified Android release assets. */
export const parseLatestAndroidReleaseList = (
  releases: unknown,
): AndroidReleaseLookup => {
  if (!Array.isArray(releases)) return { status: "unavailable" };
  const candidates: AndroidReleaseInfo[] = [];
  for (const value of releases as GitHubReleaseSummary[]) {
    if (value.draft || value.prerelease || !value.tag_name) continue;
    const versionName = value.tag_name.replace(/^v/, "");
    const parsed = parseAndroidReleaseVersion(versionName);
    if (!parsed) continue;
    const baseName = `WorshipSync-Android-${parsed.versionName}`;
    const assets = value.assets ?? [];
    const apk = assets.find((asset) => asset.name === `${baseName}.apk`);
    const metadata = assets.some((asset) => asset.name === `${baseName}.json`);
    const checksum = assets.some((asset) => asset.name === `${baseName}.apk.sha256`);
    if (!apk?.browser_download_url || !metadata || !checksum) continue;
    try {
      const url = new URL(apk.browser_download_url);
      const expectedPath = `/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/download/${value.tag_name}/${baseName}.apk`;
      if (url.protocol !== "https:" || url.hostname !== "github.com" || url.pathname !== expectedPath) continue;
    } catch {
      continue;
    }
    candidates.push({ ...parsed, apkUrl: apk.browser_download_url });
  }
  candidates.sort((left, right) => right.versionCode - left.versionCode);
  return candidates[0]
    ? { status: "available", release: candidates[0] }
    : { status: "none" };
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
      const result = parseLatestAndroidReleaseList(await response.json());
      androidReleaseCache = { expiresAt: Date.now() + androidReleaseCacheMs, result };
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
