import { loadEnv } from "vite";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CAPACITOR_DEVELOPMENT_ASSET_DIRECTORY } from "./capacitor-build-staging.mjs";
import { resolveAndroidDevelopmentEnvironment } from "./android-development-api.mjs";
import { verifyAndroidBuildManifest } from "./android-build-manifest.mjs";

const requiredFirebaseKeys = [
  "VITE_FIREBASE_API_KEY",
  "VITE_FIREBASE_AUTH_DOMAIN",
  "VITE_FIREBASE_DATABASE_URL",
  "VITE_FIREBASE_PROJECT_ID",
  "VITE_FIREBASE_STORAGE_BUCKET",
  "VITE_FIREBASE_MESSAGING_SENDER_ID",
  "VITE_FIREBASE_APP_ID",
];
const productionApiHosts = new Set(["worshipsync.net", "www.worshipsync.net"]);

export function validateAndroidBuildConfig(env) {
  const missing = requiredFirebaseKeys.filter((key) => !String(env[key] ?? "").trim());
  if (missing.length) {
    throw new Error(`Android production build is missing public Firebase configuration: ${missing.join(", ")}.`);
  }

  const couchDbHost = String(env.VITE_COUCHDB_HOST ?? "").trim();
  if (!couchDbHost) {
    throw new Error("Android production build requires VITE_COUCHDB_HOST for the intended CouchDB service.");
  }
  let couchDbUrl;
  try {
    couchDbUrl = new URL(couchDbHost);
  } catch {
    throw new Error("VITE_COUCHDB_HOST must be an absolute HTTPS URL without embedded credentials.");
  }
  if (couchDbUrl.protocol !== "https:" || couchDbUrl.username || couchDbUrl.password) {
    throw new Error("VITE_COUCHDB_HOST must use HTTPS and must not contain embedded credentials.");
  }
  if (/^(localhost|127(?:\.\d{1,3}){3}|\[?::1\]?)$/i.test(couchDbUrl.hostname) || /(^|\.)local\.worshipsync\.net$/i.test(couchDbUrl.hostname)) {
    throw new Error("VITE_COUCHDB_HOST points to a local development endpoint.");
  }

  const authMode = String(env.VITE_COUCHDB_AUTH_MODE ?? "").trim();
  if (authMode !== "legacy" && authMode !== "scoped") {
    throw new Error("Set VITE_COUCHDB_AUTH_MODE explicitly to match the selected backend.");
  }

  const apiBase = String(env.VITE_CAPACITOR_API_URL ?? "https://www.worshipsync.net/").trim();
  let apiUrl;
  try {
    apiUrl = new URL(apiBase);
  } catch {
    throw new Error("VITE_CAPACITOR_API_URL must be an absolute HTTPS URL.");
  }
  if (apiUrl.protocol !== "https:" || apiUrl.hostname === "local.worshipsync.net" || /localhost|127\.0\.0\.1/i.test(apiUrl.hostname)) {
    throw new Error("VITE_CAPACITOR_API_URL must use the production HTTPS API, not a local development endpoint.");
  }
  if (apiUrl.username || apiUrl.password || apiUrl.search || apiUrl.hash) {
    throw new Error("VITE_CAPACITOR_API_URL must not contain credentials, a query, or a fragment.");
  }

  const webBase = String(env.VITE_CAPACITOR_WEB_URL ?? "").trim();
  if (!webBase) {
    throw new Error("Set VITE_CAPACITOR_WEB_URL explicitly for Android release packaging.");
  }
  let webUrl;
  try {
    webUrl = new URL(webBase);
  } catch {
    throw new Error("VITE_CAPACITOR_WEB_URL must be an absolute HTTPS URL.");
  }
  if (
    webUrl.protocol !== "https:" ||
    webUrl.username ||
    webUrl.password ||
    webUrl.search ||
    webUrl.hash
  ) {
    throw new Error("VITE_CAPACITOR_WEB_URL must use HTTPS without credentials, a query, or a fragment.");
  }

  return { authMode, apiOrigin: apiUrl.origin, couchDbOrigin: couchDbUrl.origin };
}

export function validateAndroidDevelopmentBuildConfig(env) {
  const apiBase = String(env.VITE_CAPACITOR_API_URL ?? "").trim();
  if (!apiBase) {
    throw new Error("Android development build has no VITE_CAPACITOR_API_URL; use the local development API or an approved test API.");
  }

  let apiUrl;
  try {
    apiUrl = new URL(apiBase);
  } catch {
    throw new Error("Android development VITE_CAPACITOR_API_URL must be an absolute HTTPS URL.");
  }
  if (
    apiUrl.protocol !== "https:" ||
    apiUrl.username ||
    apiUrl.password ||
    apiUrl.search ||
    apiUrl.hash
  ) {
    throw new Error("Android development VITE_CAPACITOR_API_URL must use HTTPS without credentials, a query, or a fragment.");
  }
  if (productionApiHosts.has(apiUrl.hostname.toLowerCase())) {
    throw new Error(
      `Android development deployment targets the production API (${apiUrl.origin}). Select the local development API or an approved test API before syncing or installing.`,
    );
  }
  if (String(env.VITE_API_ENVIRONMENT ?? "").trim() !== "development") {
    throw new Error("Android development build must set VITE_API_ENVIRONMENT=development.");
  }

  return {
    apiEnvironment: "development",
    apiOrigin: apiUrl.origin,
    apiBaseUrl: apiUrl.href,
  };
}

export function verifyAndroidDevelopmentAssets(directory, apiBaseUrl) {
  const root = path.resolve(directory);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`Android development assets were not found at ${root}. Build the development Capacitor assets first.`);
  }

  const javascriptFiles = [];
  const collect = (currentDirectory) => {
    for (const entry of readdirSync(currentDirectory, { withFileTypes: true })) {
      const target = path.join(currentDirectory, entry.name);
      if (entry.isDirectory()) collect(target);
      else if (entry.isFile() && entry.name.endsWith(".js")) javascriptFiles.push(target);
    }
  };
  collect(root);
  const endpointWasBuilt = javascriptFiles.some((file) =>
    readFileSync(file, "utf8").includes(apiBaseUrl),
  );
  if (!endpointWasBuilt) {
    throw new Error(
      `Android development assets do not contain the validated API endpoint (${new URL(apiBaseUrl).origin}). Rebuild before syncing or installing.`,
    );
  }
  verifyAndroidBuildManifest(root, {
    buildEnvironment: "development",
    apiEndpoint: apiBaseUrl,
  });
  return { javascriptFileCount: javascriptFiles.length };
}

export async function verifyAndroidBackendAuthMode(env, fetchImpl = fetch) {
  const config = validateAndroidBuildConfig(env);
  const apiBase = new URL(String(env.VITE_CAPACITOR_API_URL ?? "https://www.worshipsync.net/"));
  const apiPath = apiBase.pathname.replace(/\/+$/, "");
  const endpoint = new URL(`${apiPath}/api/version`, apiBase.origin);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    let response;
    try {
      response = await fetchImpl(endpoint, {
        cache: "no-store",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
    } catch {
      throw new Error(`Could not verify CouchDB authentication mode at ${endpoint.origin}/api/version.`);
    }
    if (!response.ok) {
      throw new Error(`Backend auth-mode verification returned HTTP ${response.status}.`);
    }
    let versionInfo;
    try {
      versionInfo = await response.json();
    } catch {
      throw new Error("Backend auth-mode verification returned invalid version metadata.");
    }
    const backendMode = versionInfo?.couchDbAuthMode;
    if (backendMode !== "legacy" && backendMode !== "scoped") {
      throw new Error("The selected backend does not advertise a supported CouchDB authentication mode.");
    }
    if (backendMode !== config.authMode) {
      throw new Error(`Android client selects CouchDB ${config.authMode} mode, but the backend advertises ${backendMode}.`);
    }
    return { ...config, backendAuthMode: backendMode };
  } finally {
    clearTimeout(timeout);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const developmentBuild = process.argv.includes("--development");
  const beforeBuild = process.argv.includes("--before-build");
  const verifySyncedAssets = process.argv.includes("--verify-synced-assets");
  const mode = developmentBuild ? "capacitor-development" : "capacitor";
  const modeEnv = loadEnv(mode, process.cwd(), "");
  const resolvedEnv = { ...modeEnv, ...process.env };

  if (developmentBuild) {
    try {
      const developmentOverrides = loadEnv(mode, process.cwd(), "WORSHIPSYNC_ANDROID_DEV_API_URL");
      const developmentEnvironment = resolveAndroidDevelopmentEnvironment({
        processEnvironment: process.env,
        modeEnvironment: developmentOverrides,
      });
      const config = validateAndroidDevelopmentBuildConfig({
        ...resolvedEnv,
        ...developmentEnvironment,
      });
      if (!beforeBuild) {
        if (resolvedEnv.CAPACITOR_WEB_DIR !== CAPACITOR_DEVELOPMENT_ASSET_DIRECTORY) {
          throw new Error(`Android development deployment must sync ${CAPACITOR_DEVELOPMENT_ASSET_DIRECTORY}; refusing to use another asset directory.`);
        }
        const assets = verifyAndroidDevelopmentAssets(CAPACITOR_DEVELOPMENT_ASSET_DIRECTORY, config.apiBaseUrl);
        console.log(`Android development API environment: Development (${config.apiBaseUrl}).`);
        console.log(`Android development assets verified (${assets.javascriptFileCount} JavaScript files in ${CAPACITOR_DEVELOPMENT_ASSET_DIRECTORY}).`);
        if (verifySyncedAssets) {
          const androidPublicAssets = path.resolve("android/app/src/main/assets/public");
          const syncedAssets = verifyAndroidDevelopmentAssets(androidPublicAssets, config.apiBaseUrl);
          console.log(`Synchronized Android development assets verified (${syncedAssets.javascriptFileCount} JavaScript files in ${androidPublicAssets}).`);
        }
      } else {
        console.log(`Android development build API environment: Development (${config.apiBaseUrl}).`);
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Android development configuration is invalid.");
      process.exitCode = 1;
    }
  } else {
    void verifyAndroidBackendAuthMode(resolvedEnv).then((config) => {
      console.log(`Android production API environment: Production (${config.apiOrigin}; CouchDB ${config.couchDbOrigin}; auth mode ${config.authMode}).`);
    }).catch((error) => {
      console.error(error instanceof Error ? error.message : "Android production configuration is invalid.");
      process.exitCode = 1;
    });
  }
}
