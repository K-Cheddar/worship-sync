import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import {
  buildServerTestEnvironment,
  createHermeticServerTestEnvironment,
  resolveServerTestMode,
} from "../scripts/server-test-environment.mjs";

test("ordinary server tests isolate workspace Firebase credentials and route clients to a dead local endpoint", () => {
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

test("server test environment ignores external dotenv paths and cleans only its owned directory", async () => {
  const externalParent = await mkdtemp(path.join(tmpdir(), "worshipsync-external-dotenv-"));
  const externalDotenvPath = path.join(externalParent, ".env");
  const sentinel = "leave this developer file untouched";
  await writeFile(externalDotenvPath, sentinel, "utf8");
  const environment = await createHermeticServerTestEnvironment({
    ...process.env,
    DOTENV_CONFIG_PATH: externalDotenvPath,
    WORSHIPSYNC_ALLOW_REMOTE_TEST_SERVICES: "1",
    FIREBASE_PROJECT_ID: "production-project",
    FIREBASE_CLIENT_EMAIL: "person@example.com",
    FIREBASE_PRIVATE_KEY: "private-key",
    FIREBASE_DATABASE_URL: "https://production.example.invalid",
    FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  });

  try {
    const ownedDirectory = path.dirname(environment.env.DOTENV_CONFIG_PATH);
    assert.notEqual(ownedDirectory, externalParent);
    assert.equal(await readFile(externalDotenvPath, "utf8"), sentinel);
    assert.equal(await readFile(environment.env.DOTENV_CONFIG_PATH, "utf8"), "");
    assert.equal(environment.env.NODE_ENV, "test");
    assert.equal(environment.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:1");
    assert.equal(environment.env.FIREBASE_PROJECT_ID, "demo-worshipsync");
    assert.equal(environment.env.FIREBASE_CLIENT_EMAIL, "");
    assert.equal(environment.env.FIREBASE_PRIVATE_KEY, "");
    assert.equal(environment.env.FIREBASE_DATABASE_URL, "");
    assert.equal("WORSHIPSYNC_ALLOW_REMOTE_TEST_SERVICES" in environment.env, false);

    await environment.cleanup();
    await environment.cleanup();
    await assert.rejects(readFile(environment.env.DOTENV_CONFIG_PATH));
    assert.equal(await readFile(externalDotenvPath, "utf8"), sentinel);
  } finally {
    await environment.cleanup();
    await rm(externalParent, { recursive: true, force: true });
  }
});

test("emulator test environment retains only a validated local Firestore emulator", async () => {
  const environment = await createHermeticServerTestEnvironment({
    GCLOUD_PROJECT: "demo-worshipsync",
    FIRESTORE_EMULATOR_HOST: "localhost:8080",
  }, "emulator");
  try {
    assert.equal(environment.env.FIRESTORE_EMULATOR_HOST, "localhost:8080");
    assert.equal(environment.env.WORSHIPSYNC_SERVER_TEST_MODE, "emulator");
  } finally {
    await environment.cleanup();
  }
});
