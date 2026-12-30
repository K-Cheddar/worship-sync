import assert from "node:assert/strict";
import test from "node:test";
import { generateKeyPairSync } from "node:crypto";
import {
  getCouchDbTenantRoles,
  getCouchDbBoardRole,
  issueCouchDbJwt,
  canReadCouchDbBoardDatabase,
  resolveCouchDbCapabilities,
} from "./couchDbJwt.js";
import { BIBLE_DATABASE_NAME, BIBLE_READER_ROLE } from "./couchDbConstants.js";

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

test("church admin and full user roles remain bound to the bootstrap-selected church", () => {
  const admin = resolveCouchDbCapabilities(humanBootstrap({
    role: "admin",
    churchId: "church-a",
    database: "church-a",
    controllerAccess: "none",
    appAccess: "full",
  }));
  assert.equal(admin.access, "full");
  assert.equal(admin.database, "worship-sync-church-a");
  assert.equal(resolveCouchDbCapabilities(humanBootstrap({
    role: "member",
    churchId: "church-b",
    database: "church-b",
    controllerAccess: "full",
  })).database, "worship-sync-church-b");
});

test("service planners receive content read access without Controller edit capabilities", () => {
  const serviceEditor = resolveCouchDbCapabilities(humanBootstrap({
    role: "member",
    controllerAccess: "none",
    appAccess: "member",
    permissions: { services: "edit" },
  }));
  assert.equal(serviceEditor.access, "view");
  const serviceViewer = resolveCouchDbCapabilities(humanBootstrap({
    role: "member",
    controllerAccess: "none",
    appAccess: "member",
    permissions: { services: "view" },
  }));
  assert.equal(serviceViewer.access, "view");
  assert.throws(() => resolveCouchDbCapabilities(humanBootstrap({
    role: "member",
    controllerAccess: "none",
    appAccess: "member",
    permissions: { services: "none" },
  })), { statusCode: 403 });
  assert.throws(() => resolveCouchDbCapabilities(humanBootstrap({
    role: "member",
    controllerAccess: "",
    appAccess: "full",
    permissions: { services: "none" },
  })), { statusCode: 403 });
  const workstation = resolveCouchDbCapabilities({
    authenticated: true,
    sessionKind: "workstation",
    churchId: "church-a",
    churchStatus: "active",
    database: "church-a",
    appAccess: "view",
    permissions: { services: "edit" },
    device: { deviceId: "device-1" },
  });
  assert.equal(workstation.access, "view");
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
  assert.deepEqual(payload["_couchdb.roles"], [roles.member, BIBLE_READER_ROLE, roles.music]);
  assert.equal(payload["_couchdb.roles"].includes("_admin"), false);
  assert.equal(result.database, "worship-sync-church-a");
  assert.deepEqual(result.authorizedDatabases, ["worship-sync-church-a", BIBLE_DATABASE_NAME]);
  assert.equal(Date.parse(result.expiresAt), payload.exp * 1000);
  assert.equal(signaturePart.length > 0, true);
});

test("content-only credentials omit the Bible role and database path", () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const result = issueCouchDbJwt({
    bootstrap: humanBootstrap({ controllerAccess: "music" }),
    privateKey,
    keyId: "content-only-key",
    issuer: "worshipsync-test",
    audience: "worshipsync-content-test",
    now: 1_800_000_000_000,
    lifetimeSeconds: 300,
    includeBibleDatabase: false,
  });
  const payload = JSON.parse(Buffer.from(result.token.split(".")[1], "base64url").toString("utf8"));
  const roles = getCouchDbTenantRoles("church-a");
  assert.deepEqual(result.authorizedDatabases, ["worship-sync-church-a"]);
  assert.deepEqual(payload["_couchdb.roles"], [roles.member, roles.music]);
});

test("board access is explicit, tenant-bound, and independently optional", () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const result = issueCouchDbJwt({
    bootstrap: humanBootstrap({ controllerAccess: "full" }),
    privateKey,
    keyId: "boards-reader",
    issuer: "worshipsync-test",
    audience: "worshipsync-content-test",
    now: 1_800_000_000_000,
    lifetimeSeconds: 300,
    includeBibleDatabase: false,
    includeBoardDatabase: true,
  });
  const payload = JSON.parse(Buffer.from(result.token.split(".")[1], "base64url").toString("utf8"));
  const board = getCouchDbBoardRole("church-a");
  assert.deepEqual(result.authorizedDatabases, ["worship-sync-church-a", board.databaseName]);
  assert.deepEqual(payload["_couchdb.roles"], [
    getCouchDbTenantRoles("church-a").member,
    board.reader,
    getCouchDbTenantRoles("church-a").full,
  ]);
  assert.notEqual(board.reader, getCouchDbBoardRole("church-b").reader);
  assert.equal(payload["_couchdb.roles"].includes("_admin"), false);
});

test("board access is denied to view, music, and service-only sessions even when requested directly", () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  for (const access of ["view", "music"]) {
    const bootstrap = humanBootstrap({ controllerAccess: access });
    assert.equal(canReadCouchDbBoardDatabase(bootstrap), false);
    assert.throws(() => issueCouchDbJwt({
      bootstrap,
      privateKey,
      keyId: "board-denied",
      issuer: "worshipsync-test",
      audience: "worshipsync-content-test",
      includeBoardDatabase: true,
    }), { statusCode: 403 });
  }
  const servicePlanner = humanBootstrap({
    controllerAccess: "none",
    appAccess: "member",
    permissions: { services: "edit" },
  });
  assert.equal(canReadCouchDbBoardDatabase(servicePlanner), false);
  assert.throws(() => issueCouchDbJwt({
    bootstrap: servicePlanner,
    privateKey,
    keyId: "board-denied",
    issuer: "worshipsync-test",
    audience: "worshipsync-content-test",
    includeBoardDatabase: true,
  }), { statusCode: 403 });
});

test("board moderators and full workstations can receive only their tenant board role", () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const moderator = humanBootstrap({
    controllerAccess: "view",
    appAccess: "view",
    permissions: { boards: { moderate: true } },
  });
  assert.equal(canReadCouchDbBoardDatabase(moderator), true);
  const workstation = {
    authenticated: true,
    sessionKind: "workstation",
    churchId: "church-a",
    churchStatus: "active",
    database: "church-a",
    appAccess: "full",
    device: { deviceId: "booth-device" },
  };
  assert.equal(canReadCouchDbBoardDatabase(workstation), true);
  const credential = issueCouchDbJwt({
    bootstrap: moderator,
    privateKey,
    keyId: "board-moderator",
    issuer: "worshipsync-test",
    audience: "worshipsync-content-test",
    includeBibleDatabase: false,
    includeBoardDatabase: true,
  });
  const payload = JSON.parse(Buffer.from(credential.token.split(".")[1], "base64url").toString("utf8"));
  assert.deepEqual(credential.authorizedDatabases, [
    "worship-sync-church-a",
    getCouchDbBoardRole("church-a").databaseName,
  ]);
  assert.deepEqual(payload["_couchdb.roles"], [
    getCouchDbTenantRoles("church-a").member,
    getCouchDbBoardRole("church-a").reader,
  ]);
});

test("service planner JWT contains only the tenant membership role", () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const result = issueCouchDbJwt({
    bootstrap: humanBootstrap({
      role: "member",
      controllerAccess: "none",
      appAccess: "member",
      permissions: { services: "edit" },
    }),
    privateKey,
    keyId: "service-planner",
    issuer: "worshipsync-test",
    audience: "worshipsync-content-test",
    now: 1_800_000_000_000,
    lifetimeSeconds: 300,
    id: () => "service-planner-jti",
  });
  const payload = JSON.parse(Buffer.from(result.token.split(".")[1], "base64url").toString("utf8"));
  const tenantRoles = getCouchDbTenantRoles("church-a");
  assert.deepEqual(payload["_couchdb.roles"], [tenantRoles.member, BIBLE_READER_ROLE]);
  assert.equal(payload["_couchdb.roles"].includes(tenantRoles.full), false);
  assert.equal(payload["_couchdb.roles"].includes(tenantRoles.music), false);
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
