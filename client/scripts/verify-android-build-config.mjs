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
    throw new Error("Set VITE_COUCHDB_AUTH_MODE explicitly to match the deployed server (currently legacy in release CI).");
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

  return { authMode, apiOrigin: apiUrl.origin, couchDbOrigin: couchDbUrl.origin };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const envFiles = loadEnv("capacitor", process.cwd(), "");
  const resolvedEnv = { ...envFiles, ...process.env };
  try {
    const config = validateAndroidBuildConfig(resolvedEnv);
    console.log(`Android production configuration is valid (API ${config.apiOrigin}; CouchDB ${config.couchDbOrigin}; auth mode ${config.authMode}).`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Android production configuration is invalid.");
    process.exitCode = 1;
  }
}
