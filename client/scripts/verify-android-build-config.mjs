import { loadEnv } from "vite";
import path from "node:path";
import { fileURLToPath } from "node:url";

const requiredFirebaseKeys = [
  "VITE_FIREBASE_API_KEY",
  "VITE_FIREBASE_AUTH_DOMAIN",
  "VITE_FIREBASE_DATABASE_URL",
  "VITE_FIREBASE_PROJECT_ID",
  "VITE_FIREBASE_STORAGE_BUCKET",
  "VITE_FIREBASE_MESSAGING_SENDER_ID",
  "VITE_FIREBASE_APP_ID",
];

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
  const envFiles = loadEnv("capacitor", process.cwd(), "");
  const resolvedEnv = { ...envFiles, ...process.env };
  void verifyAndroidBackendAuthMode(resolvedEnv).then((config) => {
    console.log(`Android configuration is valid (API ${config.apiOrigin}; CouchDB ${config.couchDbOrigin}; auth mode ${config.authMode}).`);
  }).catch((error) => {
    console.error(error instanceof Error ? error.message : "Android production configuration is invalid.");
    process.exitCode = 1;
  });
}
