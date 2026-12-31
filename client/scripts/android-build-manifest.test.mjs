import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  ANDROID_BUILD_MANIFEST_FILE,
  createAndroidBuildManifest,
  verifyAndroidBuildManifest,
  writeAndroidBuildManifest,
} from "./android-build-manifest.mjs";

test("writes and verifies the intended Android environment and API endpoint", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "worshipsync-android-manifest-"));
  try {
    const manifest = createAndroidBuildManifest({
      buildEnvironment: "development",
      apiEndpoint: "https://local.worshipsync.net:5000/",
    });
    writeAndroidBuildManifest(directory, manifest);

    assert.deepEqual(JSON.parse(readFileSync(path.join(directory, ANDROID_BUILD_MANIFEST_FILE), "utf8")), manifest);
    assert.deepEqual(verifyAndroidBuildManifest(directory, manifest), manifest);
    assert.throws(
      () => verifyAndroidBuildManifest(directory, {
        buildEnvironment: "development",
        apiEndpoint: "https://test.example.com/",
      }),
      /expected development for https:\/\/test\.example\.com\//,
    );
    assert.throws(
      () => verifyAndroidBuildManifest(directory, {
        buildEnvironment: "production",
        apiEndpoint: "https://local.worshipsync.net:5000/",
      }),
      /expected production/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("rejects unsafe API endpoint values in a build manifest", () => {
  assert.throws(
    () => createAndroidBuildManifest({
      buildEnvironment: "development",
      apiEndpoint: "http://localhost:5000/",
    }),
    /must use HTTPS/,
  );
  assert.throws(
    () => createAndroidBuildManifest({
      buildEnvironment: "development",
      apiEndpoint: "https://example.com/?token=value",
    }),
    /without credentials, a query, or a fragment/,
  );
});
