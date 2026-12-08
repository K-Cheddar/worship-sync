import path from "node:path";
import { loadEnv } from "vite";
import {
  CAPACITOR_DEVELOPMENT_ASSET_DIRECTORY,
  CAPACITOR_PRODUCTION_ASSET_DIRECTORY,
} from "./capacitor-build-staging.mjs";
import { resolveAndroidDevelopmentEnvironment } from "./android-development-api.mjs";
import { createAndroidBuildManifest, writeAndroidBuildManifest } from "./android-build-manifest.mjs";
import { validateAndroidDevelopmentBuildConfig } from "./verify-android-build-config.mjs";

const developmentBuild = process.argv.includes("--development");
const mode = developmentBuild ? "capacitor-development" : "capacitor";
const outputDirectory = developmentBuild
  ? CAPACITOR_DEVELOPMENT_ASSET_DIRECTORY
  : CAPACITOR_PRODUCTION_ASSET_DIRECTORY;
const modeEnvironment = loadEnv(mode, process.cwd(), "");
const resolvedEnvironment = { ...modeEnvironment, ...process.env };

let apiEndpoint;
if (developmentBuild) {
  const developmentOverrides = loadEnv(mode, process.cwd(), "WORSHIPSYNC_ANDROID_DEV_API_URL");
  const developmentEnvironment = resolveAndroidDevelopmentEnvironment({
    processEnvironment: process.env,
    modeEnvironment: developmentOverrides,
  });
  apiEndpoint = validateAndroidDevelopmentBuildConfig({
    ...resolvedEnvironment,
    ...developmentEnvironment,
  }).apiBaseUrl;
} else {
  apiEndpoint = resolvedEnvironment.VITE_CAPACITOR_API_URL || "https://www.worshipsync.net/";
}

const manifest = createAndroidBuildManifest({
  buildEnvironment: developmentBuild ? "development" : "production",
  apiEndpoint,
});
const manifestPath = writeAndroidBuildManifest(path.resolve(outputDirectory), manifest);
console.log(`Wrote Android ${manifest.buildEnvironment} build manifest for ${manifest.apiEndpoint} to ${manifestPath}.`);
