import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_ANDROID_DEVELOPMENT_API_URL,
  resolveAndroidDevelopmentEnvironment,
} from "./android-development-api.mjs";

test("uses the local development API when shared environment files have no dev override", () => {
  assert.deepEqual(resolveAndroidDevelopmentEnvironment({
    processEnvironment: {},
    modeEnvironment: {},
  }), {
    VITE_CAPACITOR_API_URL: DEFAULT_ANDROID_DEVELOPMENT_API_URL,
    VITE_API_ENVIRONMENT: "development",
  });
});

test("accepts explicit development API overrides and preserves process-level safety checks", () => {
  assert.equal(resolveAndroidDevelopmentEnvironment({
    processEnvironment: {},
    modeEnvironment: { WORSHIPSYNC_ANDROID_DEV_API_URL: "https://demo-test.example.net/api/" },
  }).VITE_CAPACITOR_API_URL, "https://demo-test.example.net/api/");
  assert.equal(resolveAndroidDevelopmentEnvironment({
    processEnvironment: { VITE_CAPACITOR_API_URL: "https://www.worshipsync.net/" },
    modeEnvironment: { WORSHIPSYNC_ANDROID_DEV_API_URL: "https://demo-test.example.net/" },
  }).VITE_CAPACITOR_API_URL, "https://www.worshipsync.net/");
  assert.equal(resolveAndroidDevelopmentEnvironment({
    processEnvironment: { VITE_API_ENVIRONMENT: "production" },
    modeEnvironment: {},
  }).VITE_API_ENVIRONMENT, "production");
});
