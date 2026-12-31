import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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

export function parseApkSigningCertificate(output) {
  const records = [];
  const unsupportedRecords = [];
  for (const line of String(output ?? "").split(/\r?\n/)) {
    const legacy = line.match(/^Signer #(\d+) certificate SHA-256 digest:[ \t]*(.*?)[ \t]*$/);
    if (legacy) {
      records.push({ format: "legacy", signerNumber: legacy[1], fingerprint: legacy[2] });
      continue;
    }

    const schemeSpecific = line.match(/^V([\d.]+) Signer: certificate SHA-256 digest:[ \t]*(.*?)[ \t]*$/);
    if (schemeSpecific) {
      const record = { format: "scheme", scheme: schemeSpecific[1], fingerprint: schemeSpecific[2] };
      if (record.scheme === "2" || record.scheme === "3.0") records.push(record);
      else unsupportedRecords.push(record);
      continue;
    }

    if (/^V[\d.]+ Signer\b.*\bcertificate SHA-256 digest\b/.test(line) && !/\b(?:signing )?certificate lineage\b/i.test(line)) {
      unsupportedRecords.push({ format: "scheme", fingerprint: null });
    }
  }

  if (records.length + unsupportedRecords.length === 0) {
    throw new Error("APK signing certificate parsing found no signer records (missing).");
  }
  if (records.length + unsupportedRecords.length > 1) {
    throw new Error("APK signing certificate parsing found multiple signer records.");
  }
  if (unsupportedRecords.length || (records[0].format === "legacy" && records[0].signerNumber !== "1")) {
    throw new Error("APK signing certificate parsing found an unsupported signer record.");
  }

  const fingerprint = normalizeSha256Fingerprint(records[0].fingerprint);
  if (!fingerprint) {
    throw new Error("APK signing certificate parsing found a malformed signer fingerprint.");
  }
  return fingerprint;
}

export function verifyApkSigningCertificate(output, expectedFingerprint, channel) {
  const actualFingerprint = parseApkSigningCertificate(output);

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

export function findAndroidBuildTools({
  sdkRoot = process.env.ANDROID_SDK_ROOT || process.env.ANDROID_HOME,
  version = process.env.ANDROID_BUILD_TOOLS_VERSION,
} = {}) {
  if (!sdkRoot) throw new Error("Set ANDROID_SDK_ROOT or ANDROID_HOME to the Android SDK installation.");
  const buildToolsDirectory = path.join(sdkRoot, "build-tools");
  if (!existsSync(buildToolsDirectory)) {
    throw new Error(`Android SDK build-tools directory was not found: ${buildToolsDirectory}.`);
  }
  const versions = readdirSync(buildToolsDirectory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((left, right) => right.localeCompare(left, undefined, { numeric: true }));
  if (!versions.length) throw new Error("No Android SDK build-tools installation was found.");
  if (version && !/^\d+(?:\.\d+)+$/.test(version)) {
    throw new Error("ANDROID_BUILD_TOOLS_VERSION must be a dotted numeric version (for example, 35.0.0).");
  }
  if (version && !versions.includes(version)) {
    throw new Error(`Configured Android Build Tools ${version} is unavailable in ${buildToolsDirectory}; install that exact version.`);
  }
  const selectedVersion = version || versions[0];
  const selectedDirectory = path.join(buildToolsDirectory, selectedVersion);
  const executable = (name) => path.join(
    selectedDirectory,
    process.platform !== "win32" ? name : name === "apksigner" ? "apksigner.bat" : `${name}.exe`,
  );
  const apksigner = process.platform === "win32"
    ? (process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, "bin", "java.exe") : "java")
    : executable("apksigner");
  const apksignerPrefixArgs = process.platform === "win32"
    ? ["-jar", path.join(selectedDirectory, "lib", "apksigner.jar")]
    : [];
  const aapt = executable("aapt");
  if (!existsSync(aapt) || (process.platform === "win32"
    ? !existsSync(apksignerPrefixArgs[1])
    : !existsSync(apksigner))) {
    throw new Error(`Configured Android Build Tools ${selectedVersion} is incomplete; required aapt and apksigner files were not found.`);
  }
  return { aapt, apksigner, apksignerPrefixArgs, version: selectedVersion };
}

export function createAndroidReleaseMetadata({
  apk,
  versionName,
  channel = "official",
  buildTools,
  expectedSigningCertificateSha256,
  couchDbAuthMode,
  runCommand = run,
}) {
  const normalizedVersion = parseReleaseVersion(versionName).versionName;
  if (couchDbAuthMode !== "legacy" && couchDbAuthMode !== "scoped") {
    throw new Error("Set VITE_COUCHDB_AUTH_MODE explicitly to the verified backend mode before packaging.");
  }
  const names = androidReleaseAssetNames(normalizedVersion, channel);
  const badging = runCommand(buildTools.aapt, ["dump", "badging", apk]);
  const actual = parseApkBadging(badging);
  verifyApkMetadata(actual, normalizedVersion);
  const signerOutput = runCommand(buildTools.apksigner, [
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

export function prepareAndroidReleaseArtifact({
  apk,
  versionName,
  channel = "official",
  buildTools,
  expectedSigningCertificateSha256,
  couchDbAuthMode,
  outputDirectory,
  runCommand = run,
}) {
  const { actual, sha256, metadata, names } = createAndroidReleaseMetadata({
    apk,
    versionName,
    channel,
    buildTools,
    expectedSigningCertificateSha256,
    couchDbAuthMode,
    runCommand,
  });
  mkdirSync(outputDirectory, { recursive: true });
  copyFileSync(apk, path.join(outputDirectory, names.apk));
  writeFileSync(path.join(outputDirectory, names.metadata), `${JSON.stringify(metadata, null, 2)}\n`, "utf8");
  writeFileSync(path.join(outputDirectory, names.checksum), `${sha256}  ${names.apk}\n`, "utf8");
  return { actual, sha256, metadata, names };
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
  const buildTools = findAndroidBuildTools();
  const { aapt, apksigner, apksignerPrefixArgs } = buildTools;
  console.log(`Android Build Tools: ${buildTools.version}`);
  const expectedSigningCertificateSha256 = options.channel === "official"
    ? process.env.ANDROID_RELEASE_CERT_SHA256
    : process.env.ANDROID_TEST_CERT_SHA256;
  const { actual, sha256, names } = prepareAndroidReleaseArtifact({
    apk: path.resolve(options.apk),
    versionName: options.versionName,
    channel: options.channel,
    buildTools: { aapt, apksigner, apksignerPrefixArgs },
    expectedSigningCertificateSha256,
    couchDbAuthMode: process.env.VITE_COUCHDB_AUTH_MODE,
    outputDirectory,
  });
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
