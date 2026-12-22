import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { androidReleaseAssetNames, parseReleaseVersion } from "./android-release-version.mjs";

export const ANDROID_APPLICATION_ID = "net.worshipsync.app";
export const ANDROID_MIN_SDK = 24;

export function parseApkBadging(output) {
  const packageLine = output.match(/^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/m);
  const minSdkLine = output.match(/^sdkVersion:'(\d+)'/m);
  const abiLine = output.match(/^native-code:(.*)$/m);
  if (!packageLine || !minSdkLine) throw new Error("aapt did not report Android package and minimum SDK metadata.");
  const abis = abiLine?.[1].match(/'([^']+)'/g)?.map((value) => value.slice(1, -1)) ?? [];
  return {
    applicationId: packageLine[1],
    versionCode: Number(packageLine[2]),
    versionName: packageLine[3],
    minSdkVersion: Number(minSdkLine[1]),
    abis,
  };
}

export function verifyApkMetadata(actual, expectedVersion) {
  const expected = parseReleaseVersion(expectedVersion);
  if (actual.applicationId !== ANDROID_APPLICATION_ID) {
    throw new Error(`Android application ID mismatch: expected ${ANDROID_APPLICATION_ID}.`);
  }
  if (actual.versionName !== expected.versionName || actual.versionCode !== expected.versionCode) {
    throw new Error("APK versionName or versionCode does not match the WorshipSync release version.");
  }
  if (actual.minSdkVersion !== ANDROID_MIN_SDK) {
    throw new Error(`APK minimum Android version mismatch: expected API ${ANDROID_MIN_SDK}.`);
  }
  if (!actual.abis.includes("arm64-v8a")) {
    throw new Error("Universal APK does not include arm64-v8a, required for supported physical Android devices.");
  }
}

export const normalizeSha256Fingerprint = (value) => {
  const fingerprint = String(value ?? "").trim();
  if (!/^(?:[a-f\d]{64}|(?:[a-f\d]{2}:){31}[a-f\d]{2})$/i.test(fingerprint)) return null;
  const normalized = fingerprint.replace(/:/g, "").toLowerCase();
  return /^[a-f\d]{64}$/.test(normalized) ? normalized : null;
};

export function verifyApkSigningCertificate(output, expectedFingerprint, channel) {
  const signers = [...output.matchAll(/Signer #\d+ certificate SHA-256 digest:\s*([^\r\n]+)/gi)];
  if (signers.length !== 1) {
    throw new Error("APK must have exactly one verifiable signing certificate.");
  }
  const actualFingerprint = normalizeSha256Fingerprint(signers[0][1]);
  if (!actualFingerprint) {
    throw new Error("APK signing certificate fingerprint is malformed.");
  }

  const expectedValue = String(expectedFingerprint ?? "").trim();
  if (channel === "official" && !expectedValue) {
    throw new Error("Set ANDROID_RELEASE_CERT_SHA256 to the established official signing certificate fingerprint.");
  }
  if (expectedValue) {
    const expected = normalizeSha256Fingerprint(expectedValue);
    if (!expected) throw new Error("Expected Android signing certificate fingerprint must be SHA-256.");
    if (actualFingerprint !== expected) {
      throw new Error(`APK signing certificate mismatch: ${channel} APK does not match its expected identity.`);
    }
  }
  return actualFingerprint;
}

const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(command)} failed: ${(result.stderr || result.stdout).trim()}`);
  return result.stdout;
};

const findAndroidBuildTools = () => {
  const sdkRoot = process.env.ANDROID_SDK_ROOT || process.env.ANDROID_HOME;
  if (!sdkRoot) throw new Error("Set ANDROID_SDK_ROOT or ANDROID_HOME to the Android SDK installation.");
  const buildToolsDirectory = path.join(sdkRoot, "build-tools");
  const versions = readdirSync(buildToolsDirectory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((left, right) => right.localeCompare(left, undefined, { numeric: true }));
  const executable = (name) => path.join(
    buildToolsDirectory,
    versions[0] ?? "",
    process.platform !== "win32" ? name : name === "apksigner" ? "apksigner.bat" : `${name}.exe`,
  );
  const apksigner = process.platform === "win32"
    ? (process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, "bin", "java.exe") : "java")
    : executable("apksigner");
  const apksignerPrefixArgs = process.platform === "win32"
    ? ["-jar", path.join(buildToolsDirectory, versions[0] ?? "", "lib", "apksigner.jar")]
    : [];
  const aapt = executable("aapt");
  if (!versions.length) throw new Error("No Android SDK build-tools installation was found.");
  return { aapt, apksigner, apksignerPrefixArgs };
};

export function createAndroidReleaseMetadata({
  apk,
  versionName,
  channel = "official",
  buildTools,
  expectedSigningCertificateSha256,
  couchDbAuthMode,
}) {
  const normalizedVersion = parseReleaseVersion(versionName).versionName;
  if (couchDbAuthMode !== "legacy" && couchDbAuthMode !== "scoped") {
    throw new Error("Set VITE_COUCHDB_AUTH_MODE explicitly to the verified backend mode before packaging.");
  }
  const names = androidReleaseAssetNames(normalizedVersion, channel);
  const badging = run(buildTools.aapt, ["dump", "badging", apk]);
  const actual = parseApkBadging(badging);
  verifyApkMetadata(actual, normalizedVersion);
  const signerOutput = run(buildTools.apksigner, [
    ...(buildTools.apksignerPrefixArgs ?? []),
    "verify",
    "--print-certs",
    apk,
  ]);
  const signingCertificateSha256 = verifyApkSigningCertificate(
    signerOutput,
    expectedSigningCertificateSha256,
    channel,
  );

  const sha256 = createHash("sha256").update(readFileSync(apk)).digest("hex");
  return {
    actual,
    sha256,
    metadata: {
      schemaVersion: 2,
      channel,
      applicationId: ANDROID_APPLICATION_ID,
      versionName: normalizedVersion,
      versionCode: actual.versionCode,
      minSdkVersion: actual.minSdkVersion,
      abis: actual.abis,
      apk: names.apk,
      sha256,
      signingCertificateSha256,
      couchDbAuthMode,
      downloadOrigin: "https://github.com",
    },
    names,
  };
}

function main(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--apk" && args[index + 1]) options.apk = args[++index];
    else if (args[index] === "--version" && args[index + 1]) options.versionName = args[++index];
    else if (args[index] === "--channel" && args[index + 1]) options.channel = args[++index];
    else if (args[index] === "--output-dir" && args[index + 1]) options.outputDirectory = args[++index];
    else throw new Error("Usage: node scripts/prepare-android-release-artifact.mjs --apk <path> --version <major.minor.patch> [--channel official|test] [--output-dir <path>]");
  }
  if (!options.apk) throw new Error("Provide the release APK path.");
  const packageJson = JSON.parse(readFileSync("package.json", "utf8"));
  options.versionName ??= packageJson.version;
  options.channel ??= "official";
  if (options.channel !== "official" && options.channel !== "test") throw new Error("Android artifact channel must be official or test.");
  const outputDirectory = path.resolve(options.outputDirectory ?? "dist-android");
  const { aapt, apksigner, apksignerPrefixArgs } = findAndroidBuildTools();
  const expectedSigningCertificateSha256 = options.channel === "official"
    ? process.env.ANDROID_RELEASE_CERT_SHA256
    : process.env.ANDROID_TEST_CERT_SHA256;
  const { actual, sha256, metadata, names } = createAndroidReleaseMetadata({
    apk: path.resolve(options.apk),
    versionName: options.versionName,
    channel: options.channel,
    buildTools: { aapt, apksigner, apksignerPrefixArgs },
    expectedSigningCertificateSha256,
    couchDbAuthMode: process.env.VITE_COUCHDB_AUTH_MODE,
  });

  mkdirSync(outputDirectory, { recursive: true });
  const outputApk = path.join(outputDirectory, names.apk);
  copyFileSync(path.resolve(options.apk), outputApk);
  writeFileSync(path.join(outputDirectory, names.metadata), `${JSON.stringify(metadata, null, 2)}\n`, "utf8");
  writeFileSync(path.join(outputDirectory, names.checksum), `${sha256}  ${names.apk}\n`, "utf8");
  console.log(`Verified signed APK: ${names.apk}`);
  console.log(`Application ID: ${actual.applicationId}`);
  console.log(`Version: ${actual.versionName} (${actual.versionCode})`);
  console.log(`Minimum Android API: ${actual.minSdkVersion}`);
  console.log(`ABIs: ${actual.abis.join(", ")}`);
  console.log(`SHA-256: ${sha256}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Android release artifact verification failed.");
    process.exitCode = 1;
  }
}
