import assert from "node:assert/strict";
import test from "node:test";
import {
  validateAndroidBuildConfig,
  validateAndroidDevelopmentBuildConfig,
  verifyAndroidDevelopmentAssets,
  verifyAndroidBackendAuthMode,
} from "./verify-android-build-config.mjs";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAndroidBuildManifest, writeAndroidBuildManifest } from "./android-build-manifest.mjs";

const validConfig = {
  VITE_FIREBASE_API_KEY: "public-firebase-api-key",
  VITE_FIREBASE_AUTH_DOMAIN: "worshipsync.firebaseapp.com",
  VITE_FIREBASE_DATABASE_URL: "https://worshipsync.firebaseio.com",
  VITE_FIREBASE_PROJECT_ID: "worshipsync",
  VITE_FIREBASE_STORAGE_BUCKET: "worshipsync.appspot.com",
  VITE_FIREBASE_MESSAGING_SENDER_ID: "123456789",
  VITE_FIREBASE_APP_ID: "1:123456789:web:public-id",
  VITE_CAPACITOR_WEB_URL: "https://www.worshipsync.net",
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

test("validates the development API environment separately from production", () => {
  const developmentConfig = {
    VITE_CAPACITOR_API_URL: "https://local.worshipsync.net:5000/",
    VITE_API_ENVIRONMENT: "development",
  };
  assert.deepEqual(validateAndroidDevelopmentBuildConfig(developmentConfig), {
    apiEnvironment: "development",
    apiOrigin: "https://local.worshipsync.net:5000",
    apiBaseUrl: "https://local.worshipsync.net:5000/",
  });
  assert.throws(
    () => validateAndroidDevelopmentBuildConfig({
      ...developmentConfig,
      VITE_CAPACITOR_API_URL: "https://www.worshipsync.net/",
    }),
    /development deployment targets the production API/,
  );
  assert.throws(
    () => validateAndroidDevelopmentBuildConfig({
      ...developmentConfig,
      VITE_CAPACITOR_API_URL: "http://test.example.com/",
    }),
    /must use HTTPS/,
  );
  assert.throws(
    () => validateAndroidDevelopmentBuildConfig({
      ...developmentConfig,
      VITE_CAPACITOR_API_URL: "https://test.example.com/?token=value",
    }),
    /without credentials, a query, or a fragment/,
  );
  assert.throws(
    () => validateAndroidDevelopmentBuildConfig({
      ...developmentConfig,
      VITE_API_ENVIRONMENT: "production",
    }),
    /must set VITE_API_ENVIRONMENT=development/,
  );
});

test("requires the development bundle to contain the validated API endpoint", () => {
  const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), "worshipsync-android-assets-"));
  try {
    const scriptDirectory = path.join(temporaryRoot, "assets");
    mkdirSync(scriptDirectory, { recursive: true });
    writeFileSync(path.join(scriptDirectory, "index.js"), 'const api="https://local.worshipsync.net:5000/";', "utf8");
    writeAndroidBuildManifest(scriptDirectory, createAndroidBuildManifest({
      buildEnvironment: "development",
      apiEndpoint: "https://local.worshipsync.net:5000/",
    }));
    assert.deepEqual(
      verifyAndroidDevelopmentAssets(scriptDirectory, "https://local.worshipsync.net:5000/"),
      { javascriptFileCount: 1 },
    );
    assert.throws(
      () => verifyAndroidDevelopmentAssets(scriptDirectory, "https://test.example.com/"),
      /do not contain the validated API endpoint/,
    );
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test("verifies synchronized Android assets and rejects stale production assets", () => {
  const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), "worshipsync-android-synced-assets-"));
  try {
    writeFileSync(path.join(temporaryRoot, "index.js"), 'const api="https://local.worshipsync.net:5000/";', "utf8");
    writeAndroidBuildManifest(temporaryRoot, createAndroidBuildManifest({
      buildEnvironment: "development",
      apiEndpoint: "https://local.worshipsync.net:5000/",
    }));
    assert.deepEqual(
      verifyAndroidDevelopmentAssets(temporaryRoot, "https://local.worshipsync.net:5000/"),
      { javascriptFileCount: 1 },
    );

    writeAndroidBuildManifest(temporaryRoot, createAndroidBuildManifest({
      buildEnvironment: "production",
      apiEndpoint: "https://local.worshipsync.net:5000/",
    }));
    assert.throws(
      () => verifyAndroidDevelopmentAssets(temporaryRoot, "https://local.worshipsync.net:5000/"),
      /assets are production/,
    );
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test("rejects absent Firebase config and CouchDB endpoints with embedded credentials", () => {
  assert.throws(() => validateAndroidBuildConfig({}), /public Firebase configuration/);
  assert.throws(
    () => validateAndroidBuildConfig({ ...validConfig, VITE_CAPACITOR_WEB_URL: "" }),
    /Set VITE_CAPACITOR_WEB_URL explicitly/,
  );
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
  assert.throws(
    () => validateAndroidBuildConfig({ ...validConfig, VITE_CAPACITOR_API_URL: "https://api.example.com/v1/?tenant=test" }),
    /must not contain credentials, a query, or a fragment/,
  );
  assert.throws(
    () => validateAndroidBuildConfig({ ...validConfig, VITE_CAPACITOR_WEB_URL: "http://example.com" }),
    /must use HTTPS without credentials/,
  );
});

test("verifies the selected CouchDB mode against the intended API backend", async () => {
  const fetchImpl = async (url, options) => {
    assert.equal(String(url), "https://www.worshipsync.net/api/version");
    assert.equal(options.cache, "no-store");
    return { ok: true, json: async () => ({ couchDbAuthMode: "legacy" }) };
  };
  assert.deepEqual(await verifyAndroidBackendAuthMode(validConfig, fetchImpl), {
    authMode: "legacy",
    apiOrigin: "https://www.worshipsync.net",
    couchDbOrigin: "https://db.example.com",
    backendAuthMode: "legacy",
  });

  await verifyAndroidBackendAuthMode({
    ...validConfig,
    VITE_CAPACITOR_API_URL: "https://api.example.com/v1/",
  }, async (url) => {
    assert.equal(String(url), "https://api.example.com/v1/api/version");
    return { ok: true, json: async () => ({ couchDbAuthMode: "legacy" }) };
  });
});

test("keeps the backend verification timeout active until the response body is read", async () => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const timerToken = { backendVerificationTimeout: true };
  let timeoutCallback;
  let timeoutCleared = false;
  globalThis.setTimeout = (callback, delay, ...args) => {
    if (delay === 10_000) {
      timeoutCallback = callback;
      return timerToken;
    }
    return originalSetTimeout(callback, delay, ...args);
  };
  globalThis.clearTimeout = (timer) => {
    if (timer === timerToken) {
      timeoutCleared = true;
      return;
    }
    return originalClearTimeout(timer);
  };

  let finishVersionInfo;
  let markJsonStarted;
  const jsonStarted = new Promise((resolve) => { markJsonStarted = resolve; });
  try {
    const verification = verifyAndroidBackendAuthMode(validConfig, async () => ({
      ok: true,
      json: () => {
        markJsonStarted();
        return new Promise((resolve) => { finishVersionInfo = resolve; });
      },
    }));

    await jsonStarted;
    assert.equal(typeof timeoutCallback, "function");
    assert.equal(timeoutCleared, false);
    finishVersionInfo({ couchDbAuthMode: "legacy" });
    await verification;
    assert.equal(timeoutCleared, true);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

test("fails closed when the backend mode differs, is missing, or cannot be reached", async () => {
  await assert.rejects(
    verifyAndroidBackendAuthMode(validConfig, async () => ({
      ok: true,
      json: async () => ({ couchDbAuthMode: "scoped" }),
    })),
    /client selects CouchDB legacy mode, but the backend advertises scoped/,
  );
  await assert.rejects(
    verifyAndroidBackendAuthMode(validConfig, async () => ({ ok: true, json: async () => ({}) })),
    /does not advertise a supported CouchDB authentication mode/,
  );
  await assert.rejects(
    verifyAndroidBackendAuthMode(validConfig, async () => { throw new Error("network detail"); }),
    /Could not verify CouchDB authentication mode at https:\/\/www\.worshipsync\.net\/api\/version/,
  );
});
