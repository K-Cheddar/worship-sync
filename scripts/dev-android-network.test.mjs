import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { isAndroidNetworkingEnabled } from "./dev-android-network.mjs";

test("automatic Android networking is enabled by default and accepts common false values", () => {
  const originalValue = process.env.WORSHIPSYNC_ANDROID_NETWORKING;
  try {
    delete process.env.WORSHIPSYNC_ANDROID_NETWORKING;
    assert.equal(isAndroidNetworkingEnabled(), true);
  } finally {
    if (originalValue !== undefined) process.env.WORSHIPSYNC_ANDROID_NETWORKING = originalValue;
  }
  assert.equal(isAndroidNetworkingEnabled("true"), true);
  for (const value of ["false", "0", "no", "off", " OFF "]) {
    assert.equal(isAndroidNetworkingEnabled(value), false, value);
  }
});

test("root development workflows run the server, client, and shared Android networking watcher", () => {
  const packageJson = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(packageJson.scripts.dev, /concurrently --kill-others-on-fail/);
  assert.match(packageJson.scripts.dev, /npm run server/);
  assert.match(packageJson.scripts.dev, /npm run client/);
  assert.match(packageJson.scripts.dev, /node scripts\/dev-android-network\.mjs/);
  assert.equal(packageJson.scripts["dev:safe"], "node scripts/dev-safe.mjs");
  assert.match(packageJson.scripts["test:dev:android-network"], /dev-safe\.test\.mjs/);
});
