import { createHash } from "node:crypto";

const hashValue = (value) =>
  createHash("sha256").update(String(value)).digest("hex");

const readDeviceId = (value) => {
  if (typeof value !== "string") return "";
  const deviceId = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(deviceId)
    ? deviceId
    : "";
};

const readPlatformFamily = (platform, userAgent, clientPlatform, runtime) => {
  if (clientPlatform === "android" || clientPlatform === "ios") return clientPlatform;
  const values = `${platform} ${userAgent}`;
  if (/android/i.test(values)) return "android";
  if (/iphone|ipad|ipod|ios/i.test(values)) return "ios";
  if (runtime === "capacitor" && /mac/i.test(platform)) return "ios";
  if (/mac/i.test(values)) return "macos";
  if (/win/i.test(values)) return "windows";
  if (/linux/i.test(values)) return "linux";
  return String(platform || "unknown").trim().toLowerCase().slice(0, 64) || "unknown";
};

const readBrowserFamily = ({ userAgent, runtime, platformFamily }) => {
  const ua = String(userAgent || "");
  if (runtime === "electron") return "electron-chromium";
  if (
    /android/i.test(ua) &&
    (/;\s*wv\)/i.test(ua) || /version\/4\.0.*chrome\//i.test(ua))
  ) return "android-webview";
  if (runtime === "capacitor") {
    return platformFamily === "ios" ? "ios-webview" : "android-webview";
  }
  if (/edg(?:e|a|ios)?\//i.test(ua)) return "edge";
  if (/opr\//i.test(ua) || /opera/i.test(ua)) return "opera";
  if (/samsungbrowser\//i.test(ua)) return "samsung";
  if (/fxios\//i.test(ua) || /firefox\//i.test(ua)) return "firefox";
  if (/crios\//i.test(ua) || /chrome\//i.test(ua)) return "chrome";
  if (/safari\//i.test(ua)) return "safari";
  return "other";
};

const readRuntime = (body) => {
  const clientType = String(body.clientType || "").trim().toLowerCase();
  if (clientType === "capacitor") return "capacitor";
  if (clientType === "electron" || /electron\//i.test(String(body.userAgent || ""))) {
    return "electron";
  }
  return "browser";
};

/**
 * Version-tolerant fingerprint for human authentication. The persistent ID
 * distinguishes installations; runtime, browser family, and platform keep
 * the same ID from silently crossing app/browser boundaries.
 */
export const getDeviceFingerprintCandidates = (body = {}) => {
  const deviceId = readDeviceId(body?.deviceId);
  if (!deviceId) {
    return { fingerprintHash: null, legacyFingerprintHash: null };
  }

  const userAgent = typeof body.userAgent === "string" ? body.userAgent : "";
  const platform = typeof body.platform === "string" ? body.platform : "";
  const runtime = readRuntime(body);
  const clientPlatform = String(body.clientPlatform || "").trim().toLowerCase();
  const platformFamily = readPlatformFamily(platform, userAgent, clientPlatform, runtime);
  const browserFamily = readBrowserFamily({ userAgent, runtime, platformFamily });
  const normalizedIdentity = {
    deviceId,
    runtime,
    browser: browserFamily,
    platform: platformFamily,
  };
  const fingerprintHash = `wsfp_v2_${hashValue(JSON.stringify(normalizedIdentity))}`;

  // Legacy matching is exact and only available when the complete former
  // identity was sent. Do not derive it from a device ID or partial metadata.
  const legacyFingerprintHash =
    userAgent.trim() && platform.trim() && userAgent.length <= 2048 && platform.length <= 128
      ? hashValue(
          JSON.stringify({
            deviceId: body.deviceId || "",
            userAgent: body.userAgent || "",
            platform: body.platform || "",
          }),
        )
      : null;

  return { fingerprintHash, legacyFingerprintHash };
};
