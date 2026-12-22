import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (relativePath) => readFileSync(new URL(relativePath, import.meta.url), "utf8");

test("keeps release trust system-only and limits development CA trust to debug", () => {
  const manifest = read("../android/app/src/main/AndroidManifest.xml");
  const productionSecurity = read("../android/app/src/main/res/xml/network_security_config.xml");
  const debugManifest = read("../android/app/src/debug/AndroidManifest.xml");
  const debugSecurity = read("../android/app/src/debug/res/xml/network_security_config.xml");
  assert.match(manifest, /android:networkSecurityConfig="@xml\/network_security_config"/);
  assert.match(productionSecurity, /cleartextTrafficPermitted="false"/);
  assert.match(productionSecurity, /<certificates src="system"\s*\/>/);
  assert.doesNotMatch(productionSecurity, /src="user"|debug-overrides/i);
  assert.match(debugManifest, /android:networkSecurityConfig="@xml\/network_security_config"/);
  assert.match(debugSecurity, /<certificates src="user"\s*\/>/);
  assert.match(debugSecurity, /cleartextTrafficPermitted="false"/);
});

test("requires a configured release key and never selects the Android debug key", () => {
  const gradle = read("../android/app/build.gradle");
  const capacitor = read("../capacitor.config.ts");
  const activity = read("../android/app/src/main/java/net/worshipsync/app/MainActivity.java");
  assert.match(gradle, /androidReleaseSigningRequired/);
  assert.match(gradle, /signingConfigs\.create\('worshipSyncRelease'\)/);
  assert.match(gradle, /WORSHIPSYNC_ANDROID_KEYSTORE/);
  assert.doesNotMatch(gradle, /signingConfig\s+signingConfigs\.debug/);
  assert.match(capacitor, /loggingBehavior:\s*"none"/);
  assert.match(activity, /WebView\.setWebContentsDebuggingEnabled\(BuildConfig\.DEBUG\)/);
});
