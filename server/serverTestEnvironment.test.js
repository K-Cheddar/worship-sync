import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { createHermeticServerTestEnvironment } from "../scripts/server-test-environment.mjs";

test("server test environment ignores external dotenv paths and only cleans its owned directory", async () => {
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
    assert.equal(environment.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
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
