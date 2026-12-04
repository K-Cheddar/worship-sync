import assert from "node:assert/strict";
import test from "node:test";
import { validateAndroidBuildConfig } from "./verify-android-build-config.mjs";

const validConfig = {
  VITE_FIREBASE_API_KEY: "public-firebase-api-key",
  VITE_FIREBASE_AUTH_DOMAIN: "worshipsync.firebaseapp.com",
  VITE_FIREBASE_DATABASE_URL: "https://worshipsync.firebaseio.com",
  VITE_FIREBASE_PROJECT_ID: "worshipsync",
  VITE_FIREBASE_STORAGE_BUCKET: "worshipsync.appspot.com",
  VITE_FIREBASE_MESSAGING_SENDER_ID: "123456789",
  VITE_FIREBASE_APP_ID: "1:123456789:web:public-id",
  VITE_COUCHDB_HOST: "https://db.example.com",
  VITE_COUCHDB_AUTH_MODE: "legacy",
};

test("accepts public Firebase config, HTTPS CouchDB, and the production API default", () => {
  assert.deepEqual(validateAndroidBuildConfig(validConfig), {
    authMode: "legacy",
    apiOrigin: "https://www.worshipsync.net",
    couchDbOrigin: "https://db.example.com",
  });
});

test("rejects absent Firebase config and CouchDB endpoints with embedded credentials", () => {
  assert.throws(() => validateAndroidBuildConfig({}), /public Firebase configuration/);
  assert.throws(
    () => validateAndroidBuildConfig({ ...validConfig, VITE_COUCHDB_HOST: "https://user:password@db.example.com" }),
    /must use HTTPS and must not contain embedded credentials/,
  );
});

test("rejects development APIs, local CouchDB hosts, and unspecified auth modes", () => {
  assert.throws(
    () => validateAndroidBuildConfig({ ...validConfig, VITE_CAPACITOR_API_URL: "https://local.worshipsync.net:5000/" }),
    /production HTTPS API/,
  );
  assert.throws(
    () => validateAndroidBuildConfig({ ...validConfig, VITE_COUCHDB_HOST: "https://local.worshipsync.net:5000/" }),
    /local development endpoint/,
  );
  assert.throws(
    () => validateAndroidBuildConfig({ ...validConfig, VITE_COUCHDB_AUTH_MODE: "" }),
    /Set VITE_COUCHDB_AUTH_MODE explicitly/,
  );
});
