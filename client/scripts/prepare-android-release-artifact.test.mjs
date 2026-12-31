import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  findAndroidBuildTools,
  normalizeSha256Fingerprint,
  parseApkBadging,
  parseApkSigningCertificate,
  prepareAndroidReleaseArtifact,
  verifyApkMetadata,
  verifyApkSigningCertificate,
} from "./prepare-android-release-artifact.mjs";

const badging = `package: name='net.worshipsync.app' versionCode='2054000' versionName='2.54.0' platformBuildVersionName='16'\nsdkVersion:'24'\ntargetSdkVersion:'36'\nnative-code: 'arm64-v8a' 'armeabi-v7a' 'x86_64'`;
const fingerprint = "A1".repeat(32);
const otherFingerprint = "B2".repeat(32);
const publicKeyFingerprint = "C3".repeat(32);
const signerOutputs = [
  {
    name: "legacy signer output",
    line: `Signer #1 certificate SHA-256 digest: ${fingerprint}`,
    output: `Verifies\nVerified using v1 scheme (JAR signing): true\nNumber of signers: 1\nSigner #1 certificate DN: CN=Test Release\nSigner #1 certificate SHA-256 digest: ${fingerprint}\nSigner #1 certificate SHA-1 digest: ${"D4".repeat(20)}\nSigner #1 public key SHA-256 digest: ${publicKeyFingerprint}`,
  },
  {
    name: "V2 signer output",
    line: `V2 Signer: certificate SHA-256 digest: ${fingerprint}`,
    output: `Verifies\nVerified using v1 scheme (JAR signing): false\nVerified using v2 scheme (APK Signature Scheme v2): true\nNumber of signers: 1\nV2 Signer: certificate DN: CN=Test Release\nV2 Signer: certificate SHA-256 digest: ${fingerprint}\nV2 Signer: public key SHA-256 digest: ${publicKeyFingerprint}`,
  },
  {
    name: "V3.0 signer output",
    line: `V3.0 Signer: certificate SHA-256 digest: ${fingerprint}`,
    output: `Verifies\nVerified using v2 scheme (APK Signature Scheme v2): false\nVerified using v3 scheme (APK Signature Scheme v3): true\nNumber of signers: 1\nV3.0 Signer: certificate DN: CN=Test Release\nV3.0 Signer: certificate SHA-256 digest: ${fingerprint}\nV3.0 Signer: public key SHA-256 digest: ${publicKeyFingerprint}`,
  },
];

test("parses APK application, version, minimum Android version, and native ABIs", () => {
  assert.deepEqual(parseApkBadging(badging), {
    applicationId: "net.worshipsync.app",
    versionCode: 2_054_000,
    versionName: "2.54.0",
    minSdkVersion: 24,
    abis: ["arm64-v8a", "armeabi-v7a", "x86_64"],
  });
});

test("rejects mismatched identity, version, minimum SDK, and missing physical ARM support", () => {
  const valid = parseApkBadging(badging);
  assert.doesNotThrow(() => verifyApkMetadata(valid, "2.54.0"));
  assert.throws(() => verifyApkMetadata({ ...valid, applicationId: "net.other.app" }, "2.54.0"), /application ID mismatch/);
  assert.throws(() => verifyApkMetadata({ ...valid, versionCode: 1 }, "2.54.0"), /versionName or versionCode/);
  assert.throws(() => verifyApkMetadata({ ...valid, minSdkVersion: 23 }, "2.54.0"), /minimum Android version mismatch/);
  assert.throws(() => verifyApkMetadata({ ...valid, abis: ["x86_64"] }, "2.54.0"), /arm64-v8a/);
});

test("parses legacy, V2, and V3.0 signing certificate output with LF and CRLF", () => {
  for (const { name, line, output } of signerOutputs) {
    assert.equal(parseApkSigningCertificate(output), fingerprint.toLowerCase(), name);
    assert.equal(parseApkSigningCertificate(output.replaceAll("\n", "\r\n")), fingerprint.toLowerCase(), `${name} with CRLF`);
    assert.equal(parseApkSigningCertificate(`${line}\n`), fingerprint.toLowerCase(), `${name} with final LF`);
  }
});

test("does not treat source-stamp, public-key, or signing-lineage digests as the APK signer", () => {
  const output = `${signerOutputs[1].output}\nSource Stamp Signer certificate SHA-256 digest: ${otherFingerprint}\nSigning certificate lineage SHA-256 digest: ${otherFingerprint}\nV3.0 Signer signing certificate lineage SHA-256 digest: ${otherFingerprint}`;
  assert.equal(parseApkSigningCertificate(output), fingerprint.toLowerCase());
  assert.throws(
    () => parseApkSigningCertificate(`Signer #1 public key SHA-256 digest: ${publicKeyFingerprint}\nSource Stamp Signer certificate SHA-256 digest: ${otherFingerprint}\nSigning certificate lineage SHA-256 digest: ${fingerprint}`),
    /no signer records \(missing\)/,
  );
});

test("requires one well-formed signer record and rejects ambiguous or unsupported records", () => {
  for (const malformed of ["", "not-a-fingerprint", `${fingerprint} trailing-text`, "A1:".repeat(32)]) {
    assert.throws(
      () => verifyApkSigningCertificate(`V2 Signer: certificate SHA-256 digest: ${malformed}`, fingerprint, "test"),
      /malformed signer fingerprint/,
    );
  }
  assert.throws(() => verifyApkSigningCertificate("Verified using v1 scheme (JAR signing): true", "", "test"), /no signer records \(missing\)/);
  assert.throws(
    () => verifyApkSigningCertificate(`Signer #1 certificate SHA-256 digest: ${fingerprint}\nSigner #2 certificate SHA-256 digest: ${otherFingerprint}`, "", "test"),
    /multiple signer records/,
  );
  assert.throws(
    () => verifyApkSigningCertificate(`V2 Signer: certificate SHA-256 digest: ${fingerprint}\nV2 Signer: certificate SHA-256 digest: ${fingerprint}`, "", "test"),
    /multiple signer records/,
  );
  for (const ambiguousRecord of [
    `V2 Signer (SDK 24+): certificate SHA-256 digest: ${otherFingerprint}`,
    `V3.0 Signer #1: certificate SHA-256 digest: ${otherFingerprint}`,
  ]) {
    assert.throws(
      () => verifyApkSigningCertificate(`${signerOutputs[1].line}\n${ambiguousRecord}`, "", "test"),
      /multiple signer records/,
    );
    assert.throws(
      () => verifyApkSigningCertificate(ambiguousRecord, "", "test"),
      /unsupported signer record/,
    );
  }
  assert.throws(
    () => verifyApkSigningCertificate(`${signerOutputs[0].line}\n${signerOutputs[1].line}`, "", "test"),
    /multiple signer records/,
  );
  assert.throws(
    () => verifyApkSigningCertificate(`V3.1 Signer: certificate SHA-256 digest: ${fingerprint}`, "", "test"),
    /unsupported signer record/,
  );
  assert.throws(
    () => verifyApkSigningCertificate(`Signer #01 certificate SHA-256 digest: ${fingerprint}`, "", "test"),
    /unsupported signer record/,
  );
  assert.throws(
    () => verifyApkSigningCertificate(`prefix ${signerOutputs[1].line}`, "", "test"),
    /no signer records \(missing\)/,
  );
});

test("requires official APKs to match the established signing certificate", () => {
  const expected = "a1:".repeat(31) + "a1";
  assert.equal(normalizeSha256Fingerprint(expected), fingerprint.toLowerCase());
  assert.equal(normalizeSha256Fingerprint(`zz${fingerprint}`), null);
  for (const { output, name } of signerOutputs) {
    assert.equal(verifyApkSigningCertificate(output, expected, "official"), fingerprint.toLowerCase(), name);
    assert.equal(verifyApkSigningCertificate(output, "", "test"), fingerprint.toLowerCase(), name);
  }
  assert.throws(
    () => verifyApkSigningCertificate(signerOutputs[0].output, "", "official"),
    /ANDROID_RELEASE_CERT_SHA256/,
  );
  assert.throws(
    () => verifyApkSigningCertificate(signerOutputs[0].output, otherFingerprint, "official"),
    /does not match its expected identity/,
  );
  assert.throws(
    () => verifyApkSigningCertificate(signerOutputs[0].output, "not-a-sha256-fingerprint", "test"),
    /Expected Android signing certificate fingerprint must be SHA-256/,
  );
  assert.throws(
    () => verifyApkSigningCertificate(`V2 Signer: certificate SHA-256 digest: ${otherFingerprint}`, fingerprint, "test"),
    /does not match its expected identity/,
  );
});

test("selects the configured Android Build Tools version exactly and fails if it is unavailable", () => {
  const temporaryDirectory = mkdtempSync(path.join(os.tmpdir(), "worshipsync-android-sdk-"));
  try {
    const buildToolsDirectory = path.join(temporaryDirectory, "build-tools");
    for (const version of ["35.0.0", "37.0.0"]) {
      const versionDirectory = path.join(buildToolsDirectory, version);
      mkdirSync(versionDirectory, { recursive: true });
      if (process.platform === "win32") {
        writeFileSync(path.join(versionDirectory, "aapt.exe"), "test");
        mkdirSync(path.join(versionDirectory, "lib"));
        writeFileSync(path.join(versionDirectory, "lib", "apksigner.jar"), "test");
      } else {
        writeFileSync(path.join(versionDirectory, "aapt"), "test");
        writeFileSync(path.join(versionDirectory, "apksigner"), "test");
      }
    }

    assert.equal(findAndroidBuildTools({ sdkRoot: temporaryDirectory, version: "35.0.0" }).version, "35.0.0");
    assert.equal(findAndroidBuildTools({ sdkRoot: temporaryDirectory, version: "" }).version, "37.0.0");
    assert.throws(
      () => findAndroidBuildTools({ sdkRoot: temporaryDirectory, version: "36.0.0" }),
      /Configured Android Build Tools 36\.0\.0 is unavailable/,
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test("failed apksigner verification cannot create release artifacts", () => {
  const temporaryDirectory = mkdtempSync(path.join(os.tmpdir(), "worshipsync-android-artifact-"));
  const apk = path.join(temporaryDirectory, "input.apk");
  const outputDirectory = path.join(temporaryDirectory, "release-output");
  writeFileSync(apk, "test apk");
  const invoked = [];
  try {
    assert.throws(() => prepareAndroidReleaseArtifact({
      apk,
      versionName: "2.54.0",
      channel: "test",
      buildTools: { aapt: "test-aapt", apksigner: "test-apksigner" },
      expectedSigningCertificateSha256: fingerprint,
      couchDbAuthMode: "legacy",
      outputDirectory,
      runCommand(command, args) {
        invoked.push({ command, args });
        if (command === "test-aapt") return badging;
        throw new Error("apksigner failed: APK cryptographic signature verification failed");
      },
    }), /cryptographic signature verification failed/);
    assert.equal(invoked.length, 2);
    assert.equal(invoked[1].command, "test-apksigner");
    assert.equal(invoked[1].args.includes("verify"), true);
    assert.equal(existsSync(outputDirectory), false);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});
