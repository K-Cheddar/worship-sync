import assert from "node:assert/strict";
import test from "node:test";
import {
  normalizeAndroidReleaseCertificateSha256,
  requireAndroidReleaseCertificateSha256,
} from "./android-release-certificate.mjs";

const fingerprint = "a1".repeat(32);

test("normalizes colon-separated Android signing certificate fingerprints", () => {
  const colonSeparated = fingerprint.match(/.{2}/g).join(":").toUpperCase();
  assert.equal(normalizeAndroidReleaseCertificateSha256(colonSeparated), fingerprint);
  assert.equal(requireAndroidReleaseCertificateSha256(colonSeparated), fingerprint);
});

test("rejects missing or malformed Android signing certificate fingerprints", () => {
  for (const value of [undefined, "", "a1", `${fingerprint}00`, `zz${fingerprint.slice(2)}`]) {
    assert.equal(normalizeAndroidReleaseCertificateSha256(value), null);
    assert.throws(() => requireAndroidReleaseCertificateSha256(value), /VITE_ANDROID_RELEASE_CERT_SHA256/);
  }
});
