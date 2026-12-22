import assert from "node:assert/strict";
import test from "node:test";
import { androidReleaseAssetNames, parseReleaseVersion } from "./android-release-version.mjs";

test("uses monotonically increasing semantic-release version codes", () => {
  assert.deepEqual(parseReleaseVersion("2.54.0"), { versionName: "2.54.0", versionCode: 2_054_000 });
  assert.ok(parseReleaseVersion("2.54.1").versionCode > parseReleaseVersion("2.54.0").versionCode);
  assert.ok(parseReleaseVersion("2.55.0").versionCode > parseReleaseVersion("2.54.999").versionCode);
  assert.ok(parseReleaseVersion("3.0.0").versionCode > parseReleaseVersion("2.999.999").versionCode);
});

test("rejects prereleases, malformed versions, and components outside the reserved range", () => {
  for (const version of ["2.54", "v2.54.0", "2.54.0-beta.1", "2.1000.0", "2.1.1000", "2101.0.0"]) {
    assert.throws(() => parseReleaseVersion(version));
  }
});

test("keeps official and test artifact names distinct", () => {
  assert.deepEqual(androidReleaseAssetNames("2.54.0"), {
    apk: "WorshipSync-Android-2.54.0.apk",
    metadata: "WorshipSync-Android-2.54.0.json",
    checksum: "WorshipSync-Android-2.54.0.apk.sha256",
  });
  assert.equal(androidReleaseAssetNames("2.54.0", "test").apk, "WorshipSync-Android-Test-2.54.0.apk");
});
