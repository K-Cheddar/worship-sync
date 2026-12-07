import test from "node:test";
import assert from "node:assert/strict";
import { getDatabaseSessionOwnerKey } from "./databaseSessionOwner.js";

const workstationBootstrap = (overrides = {}) => ({
  authenticated: true,
  churchId: "church-a",
  database: "Church-A",
  sessionKind: "workstation",
  appAccess: "full",
  role: null,
  permissions: { teams: "none", services: "view", teamScopes: {} },
  user: null,
  device: { deviceId: "device-a", operatorName: "Alex" },
  ...overrides,
});

test("database session owner binding includes workstation device, operator, and permissions", () => {
  const ownerKey = getDatabaseSessionOwnerKey(workstationBootstrap());

  assert.deepEqual(JSON.parse(ownerKey), [
    "church-a",
    "anonymous",
    "church-a",
    "workstation",
    "device-a",
    "Alex",
    "full",
    "",
    { teams: "none", services: "view", teamScopes: {} },
  ]);
  assert.notEqual(
    getDatabaseSessionOwnerKey(workstationBootstrap({
      device: { deviceId: "device-a", operatorName: "Sam" },
    })),
    ownerKey,
  );
  assert.notEqual(
    getDatabaseSessionOwnerKey(workstationBootstrap({
      device: { deviceId: "device-b", operatorName: "Alex" },
    })),
    ownerKey,
  );
  assert.notEqual(
    getDatabaseSessionOwnerKey(workstationBootstrap({ permissions: { services: "edit" } })),
    ownerKey,
  );
  assert.equal(
    getDatabaseSessionOwnerKey(workstationBootstrap({
      permissions: { teamScopes: {}, services: "view", teams: "none" },
    })),
    ownerKey,
    "permission object property order does not change the owner binding",
  );
  const unicodeScopeOwner = getDatabaseSessionOwnerKey(workstationBootstrap({
    permissions: {
      teamScopes: { "äther": "view", zulu: "edit", Alpha: "none" },
      services: "view",
      teams: "none",
    },
  }));
  assert.deepEqual(
    Object.keys(JSON.parse(unicodeScopeOwner)[8].teamScopes),
    ["Alpha", "zulu", "äther"],
    "nested owner permissions use locale-independent code-unit ordering",
  );
});

test("database session owner binding includes human identity and access context", () => {
  const bootstrap = workstationBootstrap({
    sessionKind: "human",
    user: { uid: "user-a" },
    device: { deviceId: "trusted-device", operatorName: "Display name" },
    controllerAccess: "music",
    role: "member",
    appAccess: "view",
  });
  const ownerKey = getDatabaseSessionOwnerKey(bootstrap);

  assert.deepEqual(JSON.parse(ownerKey), [
    "church-a",
    "user-a",
    "church-a",
    "human",
    "trusted-device",
    "",
    "music",
    "member",
    { teams: "none", services: "view", teamScopes: {} },
  ]);
  assert.notEqual(
    getDatabaseSessionOwnerKey({ ...bootstrap, controllerAccess: "view" }),
    ownerKey,
  );
});

test("unauthenticated bootstraps cannot bind a CouchDB session to a database owner", () => {
  assert.equal(getDatabaseSessionOwnerKey(null), "");
  assert.equal(getDatabaseSessionOwnerKey({ authenticated: false }), "");
});
