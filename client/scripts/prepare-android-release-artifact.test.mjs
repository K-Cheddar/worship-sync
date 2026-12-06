import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeSha256Fingerprint,
  parseApkBadging,
  verifyApkMetadata,
  verifyApkSigningCertificate,
} from "./prepare-android-release-artifact.mjs";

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

test("requires official APKs to match the established signing certificate", () => {
  const actual = "A1".repeat(32);
  const expected = "a1:".repeat(31) + "a1";
  const signerOutput = `Signer #1 certificate SHA-256 digest: ${actual}`;
  assert.equal(normalizeSha256Fingerprint(expected), actual.toLowerCase());
  assert.equal(normalizeSha256Fingerprint(`zz${actual}`), null);
  assert.equal(verifyApkSigningCertificate(signerOutput, expected, "official"), actual.toLowerCase());
  assert.equal(verifyApkSigningCertificate(signerOutput, "", "test"), actual.toLowerCase());
  assert.throws(
    () => verifyApkSigningCertificate(signerOutput, "", "official"),
    /ANDROID_RELEASE_CERT_SHA256/,
  );
  assert.throws(
    () => verifyApkSigningCertificate(signerOutput, "b2".repeat(32), "official"),
    /does not match its expected identity/,
  );
  assert.throws(
    () => verifyApkSigningCertificate("Verified using v1 scheme", "", "test"),
    /exactly one verifiable signing certificate/,
  );
  assert.throws(
    () => verifyApkSigningCertificate(`${signerOutput}zz`, "", "test"),
    /fingerprint is malformed/,
  );
});
