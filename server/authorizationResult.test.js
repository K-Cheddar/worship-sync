import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyAuthorizationError,
  createAuthorizationLease,
  evaluatePrincipalAuthorization,
  AUTHORIZATION_CACHE_FRESHNESS_MS,
  resolveAuthorizationResult,
} from "./authorizationResult.js";

const member = {
  churchId: "church-1",
  sessionKind: "human",
  role: "member",
  permissions: { teams: "edit", services: "view" },
};

test("pure principal decisions keep Teams and Services capabilities independent", () => {
  assert.equal(evaluatePrincipalAuthorization({
    principal: member,
    churchId: "church-1",
    capability: "teams:view:broad",
  }).status, "allow");
  assert.equal(evaluatePrincipalAuthorization({
    principal: { ...member, permissions: { teams: "none", services: "view" } },
    churchId: "church-1",
    capability: "teams:view:broad",
  }).status, "deny");
  assert.equal(evaluatePrincipalAuthorization({
    principal: { ...member, permissions: { teams: "none", services: "view" } },
    churchId: "church-1",
    capability: "services:view",
  }).status, "allow");
  assert.equal(evaluatePrincipalAuthorization({
    principal: member,
    churchId: "another-church",
    capability: "services:view",
  }).status, "deny");
});

test("authorization lookup errors classify by structured codes and status", () => {
  for (const code of ["unavailable", 14, "deadline-exceeded", 4, "ECONNRESET", "ETIMEDOUT"]) {
    assert.equal(classifyAuthorizationError({ code }).status, "indeterminate", String(code));
  }
  assert.equal(classifyAuthorizationError({ statusCode: 503 }).status, "indeterminate");
  assert.deepEqual(classifyAuthorizationError({ statusCode: 401 }), {
    status: "deny",
    kind: "authentication",
    statusCode: 401,
    reasonCode: "AUTHENTICATION_REQUIRED",
  });
  assert.equal(classifyAuthorizationError({ statusCode: 403 }).kind, "permission");
  assert.equal(classifyAuthorizationError({ code: 7, statusCode: 403 }).status, "indeterminate");
  assert.equal(classifyAuthorizationError(new Error("deadline exceeded")).status, "indeterminate");
});

test("principal resolution is infrastructure-dependent and pure decision stays reusable", async () => {
  const result = await resolveAuthorizationResult({
    resolvePrincipal: async () => member,
    req: {},
    churchId: "church-1",
    capability: "services:view",
  });
  assert.deepEqual(result, { status: "allow", principal: member });

  const unavailable = await resolveAuthorizationResult({
    resolvePrincipal: async () => { throw Object.assign(new Error("temporary"), { code: "unavailable" }); },
    req: {},
    churchId: "church-1",
    capability: "services:view",
  });
  assert.equal(unavailable.status, "indeterminate");
});

test("successful authorization issues the approved 24-hour server lease", () => {
  const serverNow = 2_000_000_000_000;
  assert.deepEqual(createAuthorizationLease("teams", serverNow), {
    capability: "teams",
    serverNow,
    leaseExpiresAt: serverNow + 24 * 60 * 60 * 1000,
  });
  assert.equal(AUTHORIZATION_CACHE_FRESHNESS_MS, 24 * 60 * 60 * 1000);
});
