import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseReleaseVersion } from "./android-release-version.mjs";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const clientDirectory = path.dirname(scriptDirectory);
const androidDirectory = path.join(clientDirectory, "android");

function main(args) {
  let requestedVersion;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--version" && args[index + 1]) requestedVersion = args[++index];
    else if (args[index] !== "--test-artifact") {
      throw new Error("Usage: node scripts/build-android-release.mjs [--test-artifact] [--version <major.minor.patch>]");
    }
  }
  const missing = [
    "WORSHIPSYNC_ANDROID_KEYSTORE",
    "WORSHIPSYNC_ANDROID_STORE_PASSWORD",
    "WORSHIPSYNC_ANDROID_KEY_ALIAS",
    "WORSHIPSYNC_ANDROID_KEY_PASSWORD",
  ].filter((name) => !process.env[name]);
  if (missing.length) {
    throw new Error(`A signed Android release requires these environment variables: ${missing.join(", ")}. No debug key will be used.`);
  }
  if (!existsSync(process.env.WORSHIPSYNC_ANDROID_KEYSTORE)) {
    throw new Error("The configured WorshipSync Android release keystore file was not found.");
  }

  const packageJson = JSON.parse(readFileSync(path.join(clientDirectory, "package.json"), "utf8"));
  const channel = args.includes("--test-artifact") ? "test" : "official";
  const versionName = requestedVersion || process.env.WORSHIPSYNC_ANDROID_VERSION || packageJson.version;
  parseReleaseVersion(versionName);
  if (channel !== "test" && versionName !== packageJson.version) {
    throw new Error(`Release version ${versionName} does not match client/package.json (${packageJson.version}). Build from the semantic-release tag.`);
  }
  const java = process.platform === "win32" && process.env.JAVA_HOME
    ? path.join(process.env.JAVA_HOME, "bin", "java.exe")
    : "java";
  const gradleWrapper = path.join(androidDirectory, "gradle", "wrapper", "gradle-wrapper.jar");
  const result = spawnSync(
    java,
    [
      "-classpath", gradleWrapper,
      "org.gradle.wrapper.GradleWrapperMain",
      "--no-daemon", "assembleRelease", "-PandroidReleaseSigningRequired=true", `-PworshipSyncVersion=${versionName}`,
    ],
    { cwd: androidDirectory, stdio: "inherit" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("Gradle Android release assembly failed.");

  const apk = path.join(androidDirectory, "app", "build", "outputs", "apk", "release", "app-release.apk");
  const artifactArgs = [
    "scripts/prepare-android-release-artifact.mjs",
    "--apk", apk,
    "--version", versionName,
    "--channel", channel,
    "--output-dir", path.join(clientDirectory, "dist-android"),
  ];
  const artifact = spawnSync(process.execPath, artifactArgs, {
    cwd: clientDirectory,
    stdio: "inherit",
  });
  if (artifact.error) throw artifact.error;
  if (artifact.status !== 0) throw new Error("Android APK signature and metadata verification failed.");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Android release build failed.");
    process.exitCode = 1;
  }
}
