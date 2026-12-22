import path from "node:path";
import { fileURLToPath } from "node:url";

const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const MAX_VERSION_CODE = 2_100_000_000;

export function parseReleaseVersion(version) {
  const match = String(version ?? "").match(VERSION_PATTERN);
  if (!match) {
    throw new Error(`Android release version must be stable MAJOR.MINOR.PATCH: ${version}`);
  }
  const [, majorText, minorText, patchText] = match;
  const major = Number(majorText);
  const minor = Number(minorText);
  const patch = Number(patchText);
  if (minor > 999 || patch > 999) {
    throw new Error("Android versionCode reserves three digits each for minor and patch versions (0–999).");
  }
  const versionCode = major * 1_000_000 + minor * 1_000 + patch;
  if (!Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > MAX_VERSION_CODE) {
    throw new Error(`Android versionCode is outside the supported range 1–${MAX_VERSION_CODE}.`);
  }
  return { versionName: `${major}.${minor}.${patch}`, versionCode };
}

export function androidReleaseAssetNames(versionName, channel = "official") {
  const { versionName: normalizedVersion } = parseReleaseVersion(versionName);
  const prefix = channel === "test" ? "WorshipSync-Android-Test" : "WorshipSync-Android";
  return {
    apk: `${prefix}-${normalizedVersion}.apk`,
    metadata: `${prefix}-${normalizedVersion}.json`,
    checksum: `${prefix}-${normalizedVersion}.apk.sha256`,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { versionName, versionCode } = parseReleaseVersion(process.argv[2]);
    process.stdout.write(`${versionName}\t${versionCode}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "Invalid Android release version."}\n`);
    process.exitCode = 1;
  }
}

