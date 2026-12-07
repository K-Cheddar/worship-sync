import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { buildServerTestEnvironment, resolveServerTestMode } from "../scripts/server-test-environment.mjs";

test("ordinary server tests isolate workspace Firebase credentials and route direct clients to a dead local endpoint", () => {
  const env = buildServerTestEnvironment({
    FIREBASE_PROJECT_ID: "configured-project",
    FIREBASE_CLIENT_EMAIL: "service-account@example.test",
    FIREBASE_PRIVATE_KEY: "synthetic-private-key",
    FIREBASE_DATABASE_URL: "https://configured-project.firebaseio.com",
    VITE_FIREBASE_API_KEY: "synthetic-api-key",
    GOOGLE_APPLICATION_CREDENTIALS: "C:/private/service-account.json",
    GCLOUD_PROJECT: "configured-project",
    RESEND_API_KEY: "provider-test-key",
  });
  assert.equal(env.WORSHIPSYNC_SERVER_TEST_MODE, "offline");
  assert.equal(env.WORSHIPSYNC_SERVER_TEST_SUPPORT, "1");
  assert.equal(env.FIREBASE_PROJECT_ID, "demo-worshipsync");
  assert.equal(env.FIREBASE_CLIENT_EMAIL, "");
  assert.equal(env.FIREBASE_PRIVATE_KEY, "");
  assert.equal(env.FIREBASE_DATABASE_URL, "");
  assert.equal(env.VITE_FIREBASE_API_KEY, undefined);
  assert.equal(env.GCLOUD_PROJECT, "demo-worshipsync");
  assert.equal(env.GOOGLE_APPLICATION_CREDENTIALS.includes("no-adc"), true);
  assert.equal(env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:1");
  assert.equal(env.FIREBASE_AUTH_EMULATOR_HOST, "127.0.0.1:1");
  assert.equal(env.RESEND_API_KEY, "", "real email providers stay disabled in test subprocesses");
  assert.equal(env.TWILIO_AUTH_TOKEN, "");
});

test("emulator mode requires a local host and the isolated test project", () => {
  assert.deepEqual(resolveServerTestMode(["--emulator"], {
    FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", GCLOUD_PROJECT: "demo-worshipsync",
  }), { ok: true, mode: "emulator" });
  assert.equal(resolveServerTestMode(["--emulator"], {
    FIRESTORE_EMULATOR_HOST: "firestore.googleapis.com:443", GCLOUD_PROJECT: "demo-worshipsync",
  }).ok, false);
  assert.equal(resolveServerTestMode(["--emulator"], {
    FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080", GCLOUD_PROJECT: "worshipsync-d8e28",
  }).ok, false);
  assert.deepEqual(resolveServerTestMode([], { FIREBASE_PROJECT_ID: "configured-project" }), { ok: true, mode: "offline" });
});

test("offline mode refuses Firebase Admin initialization even when unsafe credentials are present", () => {
  const source = `
    import { getApps } from "firebase-admin/app";
    import { getFirebaseAdminRuntime } from "./server/firebaseAdminRuntime.js";
    const runtime = getFirebaseAdminRuntime();
    process.stdout.write(JSON.stringify({ initialized: getApps().length, hasRuntime: Boolean(runtime) }));
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "--eval", source], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: {
      ...process.env,
      WORSHIPSYNC_SERVER_TEST_MODE: "offline",
      FIREBASE_PROJECT_ID: "configured-project",
      FIREBASE_CLIENT_EMAIL: "service-account@example.test",
      FIREBASE_PRIVATE_KEY: "synthetic-private-key",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { initialized: 0, hasRuntime: false });
});
