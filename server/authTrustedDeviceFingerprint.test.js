process.env.WORSHIPSYNC_SERVER_TEST_SUPPORT = "1";
process.env.FIREBASE_PROJECT_ID = "";
process.env.FIREBASE_CLIENT_EMAIL = "";
process.env.FIREBASE_PRIVATE_KEY = "";
process.env.FIREBASE_DATABASE_URL = "";
process.env.FIRESTORE_EMULATOR_HOST = "";
process.env.RESEND_API_KEY = "";

import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getDeviceFingerprintCandidates } from "./deviceFingerprint.js";

const auth = await import("../authService.js");
const {
  authHandlers,
  COLLECTIONS,
  canSeedHumanBearerAuthForServerTests,
  queryDocs,
  seedActiveHumanBearerForServerTests,
  setSendEmailForServerTests,
  setVerifyIdTokenForServerTests,
  setDoc,
} = auth;

const createSession = () => ({
  destroy(callback) {
    callback?.();
  },
  regenerate(callback) {
    delete this.auth;
    callback?.();
  },
});

const createReq = (body = {}, session = createSession()) => ({
  body,
  headers: {},
  session,
  ip: "127.0.0.1",
  socket: { remoteAddress: "127.0.0.1" },
});

const createRes = () => ({
  statusCode: 200,
  payload: null,
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.payload = payload;
    return this;
  },
  set() {
    return this;
  },
});

let sentCode = "";
setVerifyIdTokenForServerTests(async (token) => {
  const uid = String(token || "").replace(/^token:/, "");
  if (!uid) throw new Error("Invalid Firebase identity token");
  return { uid, email: `${uid}@example.test`, email_verified: true };
});
setSendEmailForServerTests(async (message) => {
  sentCode = String(message.textBody || "").match(/\b\d{6}\b/)?.[0] || "";
  return { id: "trusted-device-test-email" };
});

after(() => {
  setVerifyIdTokenForServerTests(null);
  setSendEmailForServerTests(null);
});

const createAccount = async (label) => {
  const suffix = `${label}_${randomUUID()}`;
  const userId = `fingerprint_${suffix}`;
  const churchId = `church_${suffix}`;
  await seedActiveHumanBearerForServerTests({
    req: createReq(),
    userId,
    email: `${userId}@example.test`,
    churchId,
  });
  return { userId, churchId, token: `token:${userId}` };
};

const signIn = async (account, body) => {
  const res = createRes();
  await authHandlers.createHumanSession(
    createReq({ idToken: account.token, ...body }),
    res,
  );
  return res;
};

const legacyHash = (body) =>
  getDeviceFingerprintCandidates(body).legacyFingerprintHash;

const ensureMemoryAuth = (t) => {
  if (!canSeedHumanBearerAuthForServerTests()) {
    t.skip("Trusted-device auth tests use the isolated in-memory auth store.");
    return false;
  }
  return true;
};

test("exact legacy match migrates in place and concurrent recovery creates no duplicate", async (t) => {
  if (!ensureMemoryAuth(t)) return;
  const account = await createAccount("legacy_migrate");
  const body = {
    deviceId: "persistent-device-migrate-1234",
    clientType: "web",
    userAgent: "Mozilla/5.0 Chrome/120.0.0.0 Safari/537.36",
    platform: "Win32",
  };
  const original = {
    userId: account.userId,
    deviceFingerprintHash: legacyHash(body),
    label: "Kept device label",
    platformType: "Windows",
    createdAt: "2024-01-02T03:04:05.000Z",
    lastSeenAt: "2025-02-03T04:05:06.000Z",
    revokedAt: null,
    revokedBy: null,
  };
  await setDoc(COLLECTIONS.trustedHumanDevices, "legacy-device-migrate", original);

  const [first, second] = await Promise.all([
    signIn(account, body),
    signIn(account, body),
  ]);
  assert.equal(first.payload?.bootstrap?.authenticated, true);
  assert.equal(second.payload?.bootstrap?.authenticated, true);
  const stored = await auth.getDoc(COLLECTIONS.trustedHumanDevices, "legacy-device-migrate");
  assert.equal(stored.deviceFingerprintHash, getDeviceFingerprintCandidates(body).fingerprintHash);
  assert.equal(stored.createdAt, original.createdAt);
  assert.equal(stored.label, original.label);
  assert.equal(stored.revokedAt, null);
  assert.notEqual(stored.lastSeenAt, undefined);
  const devices = await queryDocs(COLLECTIONS.trustedHumanDevices, [
    { field: "userId", value: account.userId },
  ]);
  assert.equal(devices.length, 1);
});

test("email-code resend uses exact legacy recognition and preserves the original trusted record", async (t) => {
  if (!ensureMemoryAuth(t)) return;
  const account = await createAccount("legacy_resend");
  const body = {
    deviceId: "persistent-device-resend-1234",
    clientType: "web",
    userAgent: "Mozilla/5.0 Firefox/134.0",
    platform: "MacIntel",
    deviceLabel: "Firefox on macOS",
  };
  const pending = await signIn(account, body);
  assert.equal(pending.payload?.requiresEmailCode, true);
  const original = {
    userId: account.userId,
    deviceFingerprintHash: legacyHash(body),
    label: "Original trusted browser",
    createdAt: "2023-05-06T07:08:09.000Z",
    lastSeenAt: "2025-05-06T07:08:09.000Z",
    revokedAt: null,
    revokedBy: null,
  };
  await setDoc(COLLECTIONS.trustedHumanDevices, "legacy-resend-device", original);

  const response = createRes();
  await authHandlers.resendEmailCode(
    createReq({
      ...body,
      idToken: account.token,
      pendingAuthId: pending.payload.pendingAuthId,
    }),
    response,
  );
  assert.equal(response.statusCode, 200);
  assert.equal(response.payload?.bootstrap?.authenticated, true);
  const migrated = await auth.getDoc(COLLECTIONS.trustedHumanDevices, "legacy-resend-device");
  assert.equal(migrated.deviceFingerprintHash, getDeviceFingerprintCandidates(body).fingerprintHash);
  assert.equal(migrated.createdAt, original.createdAt);
  assert.equal(migrated.label, original.label);
  assert.equal(migrated.revokedAt, null);
});

test("a browser update without an exact legacy match requires email verification", async (t) => {
  if (!ensureMemoryAuth(t)) return;
  const account = await createAccount("legacy_version_change");
  const oldBody = {
    deviceId: "persistent-device-version-1234",
    clientType: "web",
    userAgent: "Mozilla/5.0 Chrome/120.0.0.0 Safari/537.36",
    platform: "Win32",
  };
  const newBody = {
    ...oldBody,
    userAgent: "Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36",
  };
  await setDoc(COLLECTIONS.trustedHumanDevices, "legacy-version-device", {
    userId: account.userId,
    deviceFingerprintHash: legacyHash(oldBody),
    label: "Existing browser",
    createdAt: "2024-02-03T04:05:06.000Z",
    lastSeenAt: "2025-02-03T04:05:06.000Z",
    revokedAt: null,
  });

  const response = await signIn(account, newBody);
  assert.equal(response.payload?.requiresEmailCode, true);
  assert.ok(response.payload?.pendingAuthId);
  assert.ok(sentCode);

  const verification = createRes();
  await authHandlers.verifyEmailCode(
    createReq({
      ...newBody,
      pendingAuthId: response.payload.pendingAuthId,
      code: sentCode,
    }),
    verification,
  );
  assert.equal(verification.statusCode, 200);
  assert.equal(verification.payload?.bootstrap?.authenticated, true);
  const devices = await queryDocs(COLLECTIONS.trustedHumanDevices, [
    { field: "userId", value: account.userId },
  ]);
  assert.ok(devices.some((device) =>
    device.deviceFingerprintHash === getDeviceFingerprintCandidates(newBody).fingerprintHash,
  ));

  const recovered = await signIn(account, newBody);
  assert.equal(recovered.payload?.bootstrap?.authenticated, true);
});

test("a revoked legacy device stays revoked and cannot silently recover a session", async (t) => {
  if (!ensureMemoryAuth(t)) return;
  const account = await createAccount("revoked_legacy");
  const body = {
    deviceId: "persistent-device-revoked-1234",
    clientType: "electron",
    userAgent: "Mozilla/5.0 Chrome/131.0 Electron/34.0.0",
    platform: "Win32",
  };
  const revokedAt = "2025-03-04T05:06:07.000Z";
  await setDoc(COLLECTIONS.trustedHumanDevices, "revoked-legacy-device", {
    userId: account.userId,
    deviceFingerprintHash: legacyHash(body),
    createdAt: "2024-03-04T05:06:07.000Z",
    lastSeenAt: "2025-02-04T05:06:07.000Z",
    revokedAt,
    revokedBy: "church_admin",
  });

  const response = await signIn(account, body);
  assert.equal(response.payload?.requiresEmailCode, true);
  const stored = await auth.getDoc(COLLECTIONS.trustedHumanDevices, "revoked-legacy-device");
  assert.equal(stored.revokedAt, revokedAt);
  assert.equal(stored.deviceFingerprintHash, legacyHash(body));
});

test("a new device still needs email verification, then supports silent session recovery across updates", async (t) => {
  if (!ensureMemoryAuth(t)) return;
  const account = await createAccount("new_device");
  const oldBody = {
    deviceId: "persistent-device-new-123456",
    clientType: "web",
    userAgent: "Mozilla/5.0 Firefox/129.0",
    platform: "MacIntel",
  };
  const pending = await signIn(account, oldBody);
  assert.equal(pending.payload?.requiresEmailCode, true);

  const verified = createRes();
  await authHandlers.verifyEmailCode(
    createReq({
      ...oldBody,
      pendingAuthId: pending.payload.pendingAuthId,
      code: sentCode,
    }),
    verified,
  );
  assert.equal(verified.statusCode, 200);

  const updatedBody = {
    ...oldBody,
    userAgent: "Mozilla/5.0 Firefox/134.0",
  };
  const silentRecovery = await signIn(account, updatedBody);
  assert.equal(silentRecovery.payload?.bootstrap?.authenticated, true);
  assert.equal(silentRecovery.payload?.requiresEmailCode, undefined);
});
