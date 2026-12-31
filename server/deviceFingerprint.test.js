import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { getDeviceFingerprintCandidates } from "./deviceFingerprint.js";

const fingerprint = (body) =>
  getDeviceFingerprintCandidates(body).fingerprintHash;

const legacyFingerprint = (body) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        deviceId: body.deviceId || "",
        userAgent: body.userAgent || "",
        platform: body.platform || "",
      }),
    )
    .digest("hex");

const device = (userAgent, platform = "Win32", extra = {}) => ({
  deviceId: "persistent-device-1234",
  userAgent,
  platform,
  ...extra,
});

test("Chrome and Edge updates retain the same normalized fingerprint", () => {
  assert.equal(
    fingerprint(device("Mozilla/5.0 Chrome/120.0.0.0 Safari/537.36")),
    fingerprint(device("Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36")),
  );
  assert.equal(
    fingerprint(device("Mozilla/5.0 Chrome/120.0.0.0 Edg/120.0.0.0")),
    fingerprint(device("Mozilla/5.0 Chrome/131.0.0.0 Edg/131.0.0.0")),
  );
});

test("Firefox and Safari updates retain the same normalized fingerprint", () => {
  assert.equal(
    fingerprint(device("Mozilla/5.0 Firefox/119.0")),
    fingerprint(device("Mozilla/5.0 Firefox/134.0")),
  );
  assert.equal(
    fingerprint(device("Mozilla/5.0 Version/17.0 Safari/605.1.15", "MacIntel")),
    fingerprint(device("Mozilla/5.0 Version/18.2 Safari/605.1.15", "MacIntel")),
  );
});

test("Electron and Android WebView engine updates retain their runtime identity", () => {
  assert.equal(
    fingerprint(device("Mozilla/5.0 Chrome/120.0 Electron/28.1.0", "Win32", { clientType: "electron" })),
    fingerprint(device("Mozilla/5.0 Chrome/131.0 Electron/34.0.0", "Win32", { clientType: "electron" })),
  );
  assert.equal(
    fingerprint(device("Mozilla/5.0 (Linux; Android 14; Pixel) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0 Mobile Safari/537.36; wv)", "Linux armv8l")),
    fingerprint(device("Mozilla/5.0 (Linux; Android 14; Pixel) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36; wv)", "Linux armv8l")),
  );
});

test("different devices, browser families, and installed runtimes stay distinct", () => {
  const chrome = device("Mozilla/5.0 Chrome/131.0 Safari/537.36");
  assert.notEqual(fingerprint(chrome), fingerprint({ ...chrome, deviceId: "another-device-5678" }));
  assert.notEqual(
    fingerprint(chrome),
    fingerprint({ ...chrome, userAgent: "Mozilla/5.0 Firefox/134.0" }),
  );
  assert.notEqual(
    fingerprint({ ...chrome, userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel; wv) Chrome/131.0 Mobile Safari/537.36", platform: "Linux armv8l" }),
    fingerprint({ ...chrome, userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile Safari/537.36", platform: "Linux armv8l" }),
  );
  assert.notEqual(
    fingerprint({ ...chrome, userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel; wv) Chrome/131.0 Mobile Safari/537.36", platform: "Linux armv8l", clientType: "capacitor" }),
    fingerprint({ ...chrome, userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel; wv) Chrome/131.0 Mobile Safari/537.36", platform: "Linux armv8l" }),
  );
});

test("Capacitor WebViews retain native app identity on Android and iOS", () => {
  const android = device("Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile Safari/537.36", "Linux armv8l", { clientType: "capacitor" });
  const ios = device("Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1", "iPhone", { clientType: "capacitor" });
  const ipad = device("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.2 Safari/604.1", "MacIntel", { clientType: "capacitor", clientPlatform: "ios" });
  assert.equal(fingerprint(android), fingerprint({ ...android, userAgent: android.userAgent.replace("131.0", "135.0") }));
  assert.equal(fingerprint(ios), fingerprint({ ...ios, userAgent: ios.userAgent.replace("18_2", "18_3") }));
  assert.equal(fingerprint(ipad), fingerprint({ ...ipad, userAgent: ipad.userAgent.replace("18.2", "18.3") }));
  assert.equal(fingerprint(ipad), fingerprint({ ...ipad, clientPlatform: undefined }));
  assert.notEqual(fingerprint(ipad), fingerprint({ ...ipad, clientPlatform: "android" }));
  assert.notEqual(fingerprint(android), fingerprint(ios));
});

test("fingerprints are deterministic and expose no unprefixed legacy format", () => {
  const body = device("Mozilla/5.0 Firefox/134.0");
  assert.equal(fingerprint(body), fingerprint({ ...body }));
  assert.match(fingerprint(body), /^wsfp_v2_[a-f0-9]{64}$/);
});

test("missing or malformed device IDs never produce a fingerprint or legacy candidate", () => {
  const body = device("Mozilla/5.0 Chrome/131.0 Safari/537.36");
  for (const deviceId of [undefined, null, "", "   ", 123, {}, "short", "bad\nidentifier", `x${"a".repeat(128)}`]) {
    const result = getDeviceFingerprintCandidates({ ...body, deviceId });
    assert.deepEqual(result, { fingerprintHash: null, legacyFingerprintHash: null });
  }
});

test("legacy matching is the exact former hash and requires full metadata", () => {
  const body = device("Mozilla/5.0 Chrome/131.0 Safari/537.36");
  assert.equal(getDeviceFingerprintCandidates(body).legacyFingerprintHash, legacyFingerprint(body));
  assert.equal(
    getDeviceFingerprintCandidates({ ...body, userAgent: "" }).legacyFingerprintHash,
    null,
  );
  assert.equal(
    getDeviceFingerprintCandidates({ ...body, platform: "" }).legacyFingerprintHash,
    null,
  );
});
