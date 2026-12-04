import assert from "node:assert/strict";
import test from "node:test";
import { parseApkBadging, verifyApkMetadata } from "./prepare-android-release-artifact.mjs";

const badging = `package: name='net.worshipsync.app' versionCode='2054000' versionName='2.54.0' platformBuildVersionName='16'\nsdkVersion:'24'\ntargetSdkVersion:'36'\nnative-code: 'arm64-v8a' 'armeabi-v7a' 'x86_64'`;

test("parses APK application, version, minimum Android version, and native ABIs", () => {
  assert.deepEqual(parseApkBadging(badging), {
    applicationId: "net.worshipsync.app",
    versionCode: 2_054_000,
    versionName: "2.54.0",
    minSdkVersion: 24,
    abis: ["arm64-v8a", "armeabi-v7a", "x86_64"],
  });
});

test("rejects mismatched identity, version, minimum SDK, and missing physical ARM support", () => {
  const valid = parseApkBadging(badging);
  assert.doesNotThrow(() => verifyApkMetadata(valid, "2.54.0"));
  assert.throws(() => verifyApkMetadata({ ...valid, applicationId: "net.other.app" }, "2.54.0"), /application ID mismatch/);
  assert.throws(() => verifyApkMetadata({ ...valid, versionCode: 1 }, "2.54.0"), /versionName or versionCode/);
  assert.throws(() => verifyApkMetadata({ ...valid, minSdkVersion: 23 }, "2.54.0"), /minimum Android version mismatch/);
  assert.throws(() => verifyApkMetadata({ ...valid, abis: ["x86_64"] }, "2.54.0"), /arm64-v8a/);
});
