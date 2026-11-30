import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import {
  getCouchDbTenantRoles,
  issueCouchDbJwt,
  resolveCouchDbCapabilities,
} from "./couchDbJwt.js";

const humanBootstrap = (overrides = {}) => ({
  authenticated: true,
  sessionKind: "human",
  churchId: "church-a",
  churchStatus: "active",
  database: "Church-A",
  role: "member",
  controllerAccess: "full",
  user: { uid: "user-a" },
  ...overrides,
});

test("CouchDB roles are deterministic and bound to the canonical database name", () => {
  const roles = getCouchDbTenantRoles("Church-A");
  assert.equal(roles.canonicalDatabaseName, "worship-sync-church-a");
  assert.match(roles.member, /^ws:content:[a-f0-9]{64}:member$/);
  assert.notEqual(roles.member, getCouchDbTenantRoles("church-b").member);
});

test("capability resolution accepts only current active human/workstation sessions", () => {
  assert.deepEqual(resolveCouchDbCapabilities(humanBootstrap()), {
    churchId: "church-a",
    database: "worship-sync-church-a",
    identity: "user-a",
    access: "full",
    sessionKind: "human",
  });
  assert.throws(() => resolveCouchDbCapabilities(humanBootstrap({ churchStatus: "suspended" })), { statusCode: 401 });
  assert.throws(() => resolveCouchDbCapabilities(humanBootstrap({ churchStatus: undefined })), { statusCode: 401 });
  assert.throws(() => resolveCouchDbCapabilities(humanBootstrap({ controllerAccess: "superuser" })), { statusCode: 403 });
  assert.throws(() => resolveCouchDbCapabilities(humanBootstrap({ sessionKind: "display" })), { statusCode: 401 });

  const workstation = resolveCouchDbCapabilities({
    authenticated: true,
    sessionKind: "workstation",
    churchId: "church-a",
    churchStatus: "active",
    database: "church-a",
    appAccess: "music",
    device: { deviceId: "device-1" },
  });
  assert.equal(workstation.identity, "workstation:device-1");
  assert.equal(workstation.access, "music");
});

test("JWT issuer creates a short-lived RS256 tenant token without admin roles", () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const result = issueCouchDbJwt({
    bootstrap: humanBootstrap({ controllerAccess: "music" }),
    privateKey,
    keyId: "test-rotation-1",
    issuer: "worshipsync-test",
    audience: "worshipsync-content-test",
    now: 1_800_000_000_000,
    lifetimeSeconds: 300,
    id: () => "test-jti",
  });
  const [headerPart, payloadPart, signaturePart] = result.token.split(".");
  const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
  const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
  const roles = getCouchDbTenantRoles("church-a");
  assert.equal(header.alg, "RS256");
  assert.equal(header.kid, "test-rotation-1");
  assert.equal(payload.sub, "user-a");
  assert.equal(payload.iss, "worshipsync-test");
  assert.equal(payload.aud, "worshipsync-content-test");
  assert.equal(payload.exp - payload.iat, 300);
  assert.deepEqual(payload["_couchdb.roles"], [roles.member, roles.music]);
  assert.equal(payload["_couchdb.roles"].includes("_admin"), false);
  assert.equal(result.database, "worship-sync-church-a");
  assert.equal(Date.parse(result.expiresAt), payload.exp * 1000);
  assert.equal(signaturePart.length > 0, true);
});

test("JWT issuer refuses long lifetimes and unrecognized permissions", () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  assert.throws(() => issueCouchDbJwt({
    bootstrap: humanBootstrap(), privateKey, keyId: "kid", issuer: "iss", audience: "aud", lifetimeSeconds: 301,
  }), { statusCode: 503 });
  assert.throws(() => resolveCouchDbCapabilities(humanBootstrap({ controllerAccess: "" })), { statusCode: 403 });
});
