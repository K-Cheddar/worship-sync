import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";
import {
  ANDROID_BRAND_BACKGROUND,
  generateAndroidBranding,
} from "./generate-android-branding.mjs";

const densities = [
  { name: "mdpi", scale: 1 },
  { name: "hdpi", scale: 1.5 },
  { name: "xhdpi", scale: 2 },
  { name: "xxhdpi", scale: 3 },
  { name: "xxxhdpi", scale: 4 },
];

const expectedPngs = () => {
  const paths = [];
  for (const density of densities) {
    const scale = density.scale;
    const iconSize = (dp) => Math.round(dp * scale);
    for (const name of ["ic_launcher.png", "ic_launcher_round.png"]) {
      paths.push({
        path: path.join(`mipmap-${density.name}`, name),
        width: iconSize(48),
        height: iconSize(48),
      });
    }
    paths.push({
      path: path.join(`mipmap-${density.name}`, "ic_launcher_foreground.png"),
      width: iconSize(108),
      height: iconSize(108),
    });
    paths.push({
      path: path.join(`drawable-land-${density.name}`, "splash.png"),
      width: iconSize(480),
      height: iconSize(320),
    });
    paths.push({
      path: path.join(`drawable-port-${density.name}`, "splash.png"),
      width: iconSize(320),
      height: iconSize(480),
    });
  }
  paths.push({ path: path.join("drawable", "splash.png"), width: 480, height: 320 });
  return paths;
};

test("Android launcher and splash resources are generated from WorshipSync branding at every density", async () => {
  const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "worshipsync-android-branding-"));
  const generatedDirectory = path.join(temporaryDirectory, "generated");
  try {
    await generateAndroidBranding(generatedDirectory);

    for (const expected of expectedPngs()) {
      const committedPath = new URL(`../android/app/src/main/res/${expected.path}`, import.meta.url);
      const generatedPath = path.join(generatedDirectory, expected.path);
      const committed = await readFile(committedPath);
      const generated = await readFile(generatedPath);
      assert.deepEqual(committed, generated, `${expected.path} must match the public brand source`);
      const metadata = await sharp(committed).metadata();
      assert.equal(metadata.width, expected.width, `${expected.path} width`);
      assert.equal(metadata.height, expected.height, `${expected.path} height`);
    }

    const foreground = await sharp(await readFile(
      new URL("../android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png", import.meta.url),
    )).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const foregroundCorner = (foreground.info.width - 1) * foreground.info.channels;
    assert.equal(foreground.data[3], 0, "adaptive foreground keeps transparent background");
    assert.equal(foreground.data[foregroundCorner + 3], 0, "adaptive foreground corner stays transparent");

    const legacy = await sharp(await readFile(
      new URL("../android/app/src/main/res/mipmap-mdpi/ic_launcher.png", import.meta.url),
    )).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(legacy.data[3], 255, "legacy icon background is opaque");
    assert.equal(ANDROID_BRAND_BACKGROUND, "#2B3443");

    const round = await sharp(await readFile(
      new URL("../android/app/src/main/res/mipmap-mdpi/ic_launcher_round.png", import.meta.url),
    )).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(round.data[3], 0, "round legacy icon has transparent corners");
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test("Android manifest and launch theme use branded launcher and splash resources", async () => {
  const manifest = await readFile(new URL("../android/app/src/main/AndroidManifest.xml", import.meta.url), "utf8");
  const styles = await readFile(new URL("../android/app/src/main/res/values/styles.xml", import.meta.url), "utf8");
  const background = await readFile(new URL("../android/app/src/main/res/values/ic_launcher_background.xml", import.meta.url), "utf8");
  const applicationGradle = await readFile(new URL("../android/app/build.gradle", import.meta.url), "utf8");
  const adaptiveIcon = await readFile(new URL("../android/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml", import.meta.url), "utf8");
  const adaptiveRoundIcon = await readFile(new URL("../android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml", import.meta.url), "utf8");

  assert.match(manifest, /android:icon="@mipmap\/ic_launcher"/);
  assert.match(manifest, /android:roundIcon="@mipmap\/ic_launcher_round"/);
  assert.match(background, /#2B3443/);
  assert.match(styles, /windowSplashScreenAnimatedIcon/);
  assert.match(styles, /@mipmap\/ic_launcher_foreground/);
  assert.match(styles, /@drawable\/splash/);
  assert.match(adaptiveIcon, /@mipmap\/ic_launcher_foreground/);
  assert.match(adaptiveRoundIcon, /@mipmap\/ic_launcher_foreground/);
  assert.match(applicationGradle, /applicationId\s+"net\.worshipsync\.app"/);
  assert.match(applicationGradle, /signingConfigs\.create\('worshipSyncRelease'\)/);
});
