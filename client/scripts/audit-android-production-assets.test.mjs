import assert from "node:assert/strict";
import test from "node:test";
import { findProductionAssetFindings } from "./audit-android-production-assets.mjs";

test("accepts public Firebase configuration and the production CouchDB host", () => {
  assert.deepEqual(findProductionAssetFindings([
    { name: "assets/index.js", content: "apiKey: 'public-key'; endpoint: 'https://db.example.com'" },
  ]), []);
});

test("flags development endpoints, reverse proxy configuration, diagnostics, and secret files", () => {
  const findings = findProductionAssetFindings([
    { name: "assets/index.js", content: "https://local.worshipsync.net:5000/ WORSHIPSYNC_ANDROID_PROXY" },
    { name: "assets/route.js", content: "/dev/native-storage" },
    { name: "assets/index.js.map", content: "source" },
    { name: "assets/root.pem", content: "certificate" },
    { name: "assets/index.js", content: "VITE_DB_URL https://user:secret@db.example.com" },
  ]);
  assert.deepEqual(findings.map((finding) => finding.reason), [
    "local development API",
    "Android reverse proxy configuration",
    "development route",
    "prohibited .map asset",
    "prohibited .pem asset",
    "legacy private CouchDB setting",
    "URL credentials",
  ]);
  assert.equal(JSON.stringify(findings).includes("secret"), false);
});
