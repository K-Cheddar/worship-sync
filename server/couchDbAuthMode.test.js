import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import {
  resolveCouchDbAuthMode,
  validateCouchDbDeploymentEnvironment,
} from "./couchDbAuthMode.js";

const baseServerEnv = {
  COUCHDB_AUTH_MODE: "legacy",
  COUCHDB_HOST: "db.example.test",
  COUCHDB_USER: "server-user",
  COUCHDB_PASSWORD: "synthetic-secret",
};
const baseClientEnv = {
  VITE_COUCHDB_AUTH_MODE: "legacy",
  VITE_COUCHDB_HOST: "https://db.example.test",
};

test("server auth mode fails closed when missing or invalid", () => {
  for (const value of [undefined, "", "automatic", " SCOPED "]) {
    if (value === " SCOPED ") {
      assert.equal(resolveCouchDbAuthMode(value), "scoped");
    } else {
      assert.throws(() => resolveCouchDbAuthMode(value), /explicitly set/);
    }
  }
  assert.equal(resolveCouchDbAuthMode(" legacy "), "legacy");
});

test("preflight accepts explicit legacy configuration and rejects mixed client/server modes", () => {
  assert.deepEqual(
    validateCouchDbDeploymentEnvironment({ serverEnv: baseServerEnv, clientEnv: baseClientEnv }).errors,
    [],
  );
  const mismatch = validateCouchDbDeploymentEnvironment({
    serverEnv: baseServerEnv,
    clientEnv: { ...baseClientEnv, VITE_COUCHDB_AUTH_MODE: "scoped" },
  });
  assert.ok(mismatch.errors.some((error) => error.includes("must match")));
  assert.ok(validateCouchDbDeploymentEnvironment({
    serverEnv: baseServerEnv,
    clientEnv: { ...baseClientEnv, VITE_COUCHDB_AUTH_MODE: "" },
  }).errors.some((error) => error.includes("explicitly")));
});

test("scoped preflight requires provisioning credentials and signing configuration", () => {
  const result = validateCouchDbDeploymentEnvironment({
    serverEnv: { ...baseServerEnv, COUCHDB_AUTH_MODE: "scoped" },
    clientEnv: { ...baseClientEnv, VITE_COUCHDB_AUTH_MODE: "scoped" },
  });
  for (const name of [
    "COUCHDB_PROVISIONER_USER",
    "COUCHDB_PROVISIONER_PASSWORD",
    "COUCHDB_JWT_PRIVATE_KEY",
    "COUCHDB_JWT_KEY_ID",
    "COUCHDB_JWT_ISSUER",
    "COUCHDB_JWT_AUDIENCE",
  ]) {
    assert.ok(result.errors.some((error) => error.includes(name)), name);
  }
  assert.ok(result.errors.every((error) => !error.includes("synthetic-secret")));
});

test("scoped preflight accepts an RSA signing key and enforces TTL bounds", () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const serverEnv = {
    ...baseServerEnv,
    COUCHDB_AUTH_MODE: "scoped",
    COUCHDB_PROVISIONER_USER: "provisioner",
    COUCHDB_PROVISIONER_PASSWORD: "synthetic-provisioning-secret",
    COUCHDB_JWT_PRIVATE_KEY: privateKey,
    COUCHDB_JWT_KEY_ID: "key-1",
    COUCHDB_JWT_ISSUER: "worshipsync-test",
    COUCHDB_JWT_AUDIENCE: "worshipsync-content",
    COUCHDB_JWT_TTL_SECONDS: "300",
  };
  const clientEnv = { ...baseClientEnv, VITE_COUCHDB_AUTH_MODE: "scoped" };
  assert.deepEqual(validateCouchDbDeploymentEnvironment({ serverEnv, clientEnv }).errors, []);
  assert.ok(validateCouchDbDeploymentEnvironment({
    serverEnv: { ...serverEnv, COUCHDB_JWT_TTL_SECONDS: "301" },
    clientEnv,
  }).errors.some((error) => error.includes("TTL_SECONDS")));
  assert.ok(validateCouchDbDeploymentEnvironment({
    serverEnv: { ...serverEnv, COUCHDB_JWT_PRIVATE_KEY: "not-a-key" },
    clientEnv,
  }).errors.some((error) => error.includes("valid RSA private key")));
});
