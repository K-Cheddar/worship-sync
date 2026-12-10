import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getApps } from "firebase-admin/app";

test("hermetic server tests refuse populated developer Firebase credentials", async () => {
  const names = [
    "NODE_ENV",
    "FIREBASE_PROJECT_ID",
    "FIREBASE_CLIENT_EMAIL",
    "FIREBASE_PRIVATE_KEY",
    "WORSHIPSYNC_ALLOW_REMOTE_TEST_SERVICES",
  ];
  const original = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  process.env.NODE_ENV = "test";
  process.env.FIREBASE_PROJECT_ID = "production-project-from-developer-env";
  process.env.FIREBASE_CLIENT_EMAIL = "developer@production-project.iam.gserviceaccount.com";
  process.env.FIREBASE_PRIVATE_KEY = "-----BEGIN PRIVATE KEY-----\\nsynthetic-test-key\\n-----END PRIVATE KEY-----";
  delete process.env.WORSHIPSYNC_ALLOW_REMOTE_TEST_SERVICES;
  const appsBefore = getApps().length;

  try {
    const runtime = await import(`./firebaseAdminRuntime.js?hermetic-test=${randomUUID()}`);
    assert.throws(
      () => runtime.getFirebaseAdminRuntime(),
      /disabled for hermetic server tests/,
    );
    assert.equal(getApps().length, appsBefore, "refused credentials must not initialize a Firebase Admin app");
  } finally {
    for (const name of names) {
      if (original[name] === undefined) delete process.env[name];
      else process.env[name] = original[name];
    }
  }
});
