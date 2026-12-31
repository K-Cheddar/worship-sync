import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const ANDROID_BUILD_MANIFEST_FILE = "android-build-manifest.json";

export const createAndroidBuildManifest = ({ buildEnvironment, apiEndpoint }) => {
  if (buildEnvironment !== "development" && buildEnvironment !== "production") {
    throw new Error("Android build manifest environment must be development or production.");
  }

  let apiUrl;
  try {
    apiUrl = new URL(String(apiEndpoint ?? ""));
  } catch {
    throw new Error("Android build manifest requires an absolute HTTPS API endpoint.");
  }
  if (apiUrl.protocol !== "https:" || apiUrl.username || apiUrl.password || apiUrl.search || apiUrl.hash) {
    throw new Error("Android build manifest API endpoint must use HTTPS without credentials, a query, or a fragment.");
  }

  return {
    version: 1,
    buildEnvironment,
    apiEndpoint: apiUrl.href,
  };
};

export const writeAndroidBuildManifest = (directory, manifest) => {
  const outputDirectory = path.resolve(directory);
  mkdirSync(outputDirectory, { recursive: true });
  const manifestPath = path.join(outputDirectory, ANDROID_BUILD_MANIFEST_FILE);
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  return manifestPath;
};

export const verifyAndroidBuildManifest = (directory, expectedValues) => {
  const manifestPath = path.join(path.resolve(directory), ANDROID_BUILD_MANIFEST_FILE);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    throw new Error(`Android build manifest is missing or invalid at ${manifestPath}.`);
  }

  const expected = createAndroidBuildManifest(expectedValues);
  if (
    manifest.version !== expected.version ||
    manifest.buildEnvironment !== expected.buildEnvironment ||
    manifest.apiEndpoint !== expected.apiEndpoint
  ) {
    throw new Error(
      `Android assets are ${manifest.buildEnvironment || "unidentified"} for ${manifest.apiEndpoint || "an unknown API"}; expected ${expected.buildEnvironment} for ${expected.apiEndpoint}. Rebuild and synchronize before installing.`,
    );
  }
  return manifest;
};
