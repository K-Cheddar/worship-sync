import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveAuthorizationFeatureFlags,
  adaptLegacyPrincipal,
  evaluateCapability,
} from "../shared/authorization/index.js";
import { createAuthorizationShadowRecorder } from "./authorizationShadow.js";
import { createAuthorizationAdapter } from "./authorizationAdapter.js";

const env = (values = {}) => ({ NODE_ENV: "test", ...values });

test("authorization feature flags default off and malformed values disable every new path", () => {
  assert.deepEqual(resolveAuthorizationFeatureFlags(env()), {
    configurationValid: true,
    shadowEnabled: false,
    enforcementRequested: false,
    enforcementEnabled: false,
    productionApprovalRequired: false,
  });
  for (const value of ["1", "yes", "TRUE", "enabled", true]) {
    const flags = resolveAuthorizationFeatureFlags(env({ AUTHZ_GRANULAR_ENFORCEMENT: value }));
    assert.equal(flags.configurationValid, false);
    assert.equal(flags.enforcementEnabled, false);
    assert.equal(flags.shadowEnabled, false);
  }
  assert.equal(resolveAuthorizationFeatureFlags({}).enforcementEnabled, false);
});

test("production enforcement stays off without explicit approval", () => {
  const requested = resolveAuthorizationFeatureFlags({
    NODE_ENV: "production",
    AUTHZ_GRANULAR_ENFORCEMENT: "true",
  });
  assert.equal(requested.enforcementRequested, true);
  assert.equal(requested.enforcementEnabled, false);
  assert.equal(requested.productionApprovalRequired, true);

  const approved = resolveAuthorizationFeatureFlags({
    NODE_ENV: "production",
    AUTHZ_GRANULAR_ENFORCEMENT: "true",
    AUTHZ_PRODUCTION_ENFORCEMENT_APPROVED: "true",
  });
  assert.equal(approved.enforcementEnabled, true);
});

test("legacy adapter preserves independent Controller, Teams, Services and Board axes", () => {
  const legacy = adaptLegacyPrincipal({
    sessionKind: "human",
    authenticated: true,
    churchId: "c1",
    role: "member",
    controllerAccess: "none",
    permissions: {
      teams: "none",
      services: "none",
      teamScopes: { cameraTeam: "edit", audioTeam: "view" },
      boards: { moderate: true },
    },
  });
  assert.equal(legacy.grants.some((grant) => grant.capability === "controller.presentation.operate"), false);
  assert.equal(legacy.grants.some((grant) => grant.capability === "boards.moderate"), true);
  assert.equal(legacy.grants.some((grant) => grant.capability === "teams.schedule.assignments.edit" && grant.scope.id === "cameraTeam"), true);
  assert.equal(legacy.grants.some((grant) => grant.capability === "teams.schedule.assignments.edit" && grant.scope.id === "audioTeam"), false);
  assert.equal(legacy.grants.some((grant) => grant.capability === "services.plan.view"), false);

  const admin = adaptLegacyPrincipal({ sessionKind: "human", churchId: "c1", role: "admin" });
  assert.deepEqual(admin.grants.map(({ capability, scope }) => [capability, scope]), [
    ["church.admin", { type: "church", id: "c1" }],
    ["boards.view", { type: "church", id: "c1" }],
    ["boards.moderate", { type: "church", id: "c1" }],
    ["boards.administer", { type: "church", id: "c1" }],
  ]);
  assert.equal(admin.grants.some((grant) => grant.capability === "boards.delete"), false);
  const effectiveAdmin = {
    ...admin,
    authenticated: true,
    credentialActive: true,
    membership: { active: true, churchId: "c1" },
  };
  const adminBoardContext = {
    churchId: "c1",
    resource: { churchId: "c1", scope: { type: "church", id: "c1" } },
    ownership: { churches: { c1: { churchId: "c1", status: "active" } }, teams: {}, categories: {}, positions: {}, serviceTypes: {} },
    now: Date.parse("2026-12-10T12:00:00.000Z"),
  };
  for (const capability of ["boards.moderate", "boards.administer", "boards.delete"]) {
    assert.equal(evaluateCapability({ ...adminBoardContext, principal: effectiveAdmin, capability }).status, "allow");
  }
});

test("legacy Board-only policy never becomes Controller or church admin authority", () => {
  const legacy = adaptLegacyPrincipal({
    sessionKind: "human",
    churchId: "c1",
    role: "member",
    controllerAccess: "none",
    permissions: { teams: "none", services: "none", boards: { moderate: true } },
  });
  assert.deepEqual(legacy.grants.map((grant) => grant.capability), ["boards.view", "boards.moderate"]);
});

test("Controller Full preserves approved Board moderation without granting deletion", () => {
  const controller = adaptLegacyPrincipal({
    sessionKind: "human",
    churchId: "c1",
    role: "member",
    controllerAccess: "full",
    permissions: { teams: "none", services: "none" },
  });
  assert.equal(controller.grants.some((grant) => grant.capability === "controller.music.edit"), true);
  assert.equal(controller.grants.some((grant) => grant.capability === "boards.view"), true);
  assert.equal(controller.grants.some((grant) => grant.capability === "boards.moderate"), true);
  assert.equal(controller.grants.some((grant) => grant.capability === "boards.administer"), true);
  assert.equal(controller.grants.some((grant) => grant.capability === "boards.delete"), false);
  const boardContext = {
    churchId: "c1",
    resource: { churchId: "c1", scope: { type: "church", id: "c1" } },
    ownership: { churches: { c1: { churchId: "c1", status: "active" } }, teams: {}, categories: {}, positions: {}, serviceTypes: {} },
    now: Date.parse("2026-12-10T12:00:00.000Z"),
  };
  const controllerPrincipal = {
    ...controller,
    authenticated: true,
    credentialActive: true,
    membership: { active: true, churchId: "c1" },
  };
  for (const capability of ["boards.moderate", "boards.administer"]) {
    assert.equal(evaluateCapability({ ...boardContext, principal: controllerPrincipal, capability }).status, "allow");
  }
  assert.equal(evaluateCapability({ ...boardContext, principal: controllerPrincipal, capability: "boards.delete" }).status, "deny");

  const pairedWorkstation = adaptLegacyPrincipal({
    sessionKind: "workstation",
    churchId: "c1",
    controllerAccess: "full",
    device: { eligible: true },
  });
  assert.equal(pairedWorkstation.grants.some((grant) => grant.capability === "boards.moderate"), true);
  assert.equal(pairedWorkstation.grants.some((grant) => grant.capability === "boards.delete"), false);
  const workstationPrincipal = {
    ...pairedWorkstation,
    authenticated: true,
    credentialActive: true,
    device: { eligible: true, churchId: "c1" },
  };
  for (const capability of ["boards.moderate", "boards.administer"]) {
    assert.equal(evaluateCapability({ ...boardContext, principal: workstationPrincipal, capability }).status, "allow");
  }
  assert.equal(evaluateCapability({ ...boardContext, principal: workstationPrincipal, capability: "boards.delete" }).status, "deny");
});

test("shadow diagnostics are redacted, deduplicated, and mismatch-only", () => {
  const logs = [];
  let now = 10_000;
  const recorder = createAuthorizationShadowRecorder({
    enabled: true,
    logger: (event) => logs.push(event),
    now: () => now,
  });
  const denied = { status: "deny", reasonCode: "NO_MATCHING_GRANT" };
  assert.equal(recorder.record({ legacyDecision: true, authorization: denied, capability: "teams.view", churchId: "church-private", principalType: "human", route: "teams.sse" }), true);
  assert.equal(recorder.record({ legacyDecision: true, authorization: denied, capability: "teams.view", churchId: "church-private", principalType: "human", route: "teams.sse" }), false);
  assert.equal(recorder.record({ legacyDecision: false, authorization: denied, capability: "teams.view", churchId: "church-private", principalType: "human", route: "teams.sse" }), false);
  now += 60_001;
  recorder.record({ legacyDecision: true, authorization: denied, capability: "teams.view", churchId: "church-private", principalType: "human", route: "teams.sse" });
  assert.equal(logs.length, 2);
  const diagnostic = JSON.stringify(logs[0]);
  for (const forbidden of ["church-private", "email", "token", "password", "schedule", "user@"]) {
    assert.equal(diagnostic.toLowerCase().includes(forbidden), false);
  }
  assert.equal(logs[0].churchRef.length, 12);
  assert.equal(logs[0].reasonCode, "NO_MATCHING_GRANT");
});

test("legacy enforcement remains authoritative in shadow mode and errors cannot grant", async () => {
  const recorder = createAuthorizationShadowRecorder({ enabled: true, logger: () => {} });
  const principal = {
    sessionKind: "human", authenticated: true, churchId: "c1", role: "member",
    permissions: { teams: "none", services: "none" },
  };
  let granularRuns = 0;
  const adapter = createAuthorizationAdapter({
    capability: "teams.view",
    route: "teams.test",
    authorizeLegacy: async () => true,
    resolveContext: async () => {
      granularRuns += 1;
      return {
        principal: adaptLegacyPrincipal(principal),
        churchId: "c1",
        resource: { churchId: "c1", scope: { type: "church", id: "c1" } },
        ownership: { churches: { c1: { status: "active" } }, teams: {}, categories: {}, positions: {}, serviceTypes: {} },
      };
    },
    environment: env({ AUTHZ_SHADOW_MODE: "true" }),
    recorder,
  });
  assert.equal((await adapter({})).status, "allow");
  assert.equal(granularRuns, 1);

  const brokenDiagnostics = createAuthorizationAdapter({
    capability: "teams.view",
    route: "teams.test",
    authorizeLegacy: async () => true,
    resolveContext: async () => ({
      principal: adaptLegacyPrincipal(principal),
      churchId: "c1",
      resource: { churchId: "c1", scope: { type: "church", id: "c1" } },
      ownership: { churches: { c1: { status: "active" } }, teams: {}, categories: {}, positions: {}, serviceTypes: {} },
    }),
    environment: env({ AUTHZ_SHADOW_MODE: "true" }),
    recorder: { record: () => { throw new Error("diagnostics unavailable"); } },
  });
  assert.equal((await brokenDiagnostics({})).status, "allow");

  const invalidFlags = createAuthorizationAdapter({
    capability: "teams.view",
    authorizeLegacy: async () => true,
    resolveContext: async () => { throw new Error("must not resolve"); },
    environment: env({ AUTHZ_GRANULAR_ENFORCEMENT: "perhaps" }),
  });
  assert.equal((await invalidFlags({})).status, "allow");
});

test("granular enforcement returns indeterminate and never replaces legacy on a resolution outage", async () => {
  const adapter = createAuthorizationAdapter({
    capability: "teams.view",
    authorizeLegacy: async () => true,
    resolveContext: async () => { throw Object.assign(new Error("down"), { code: "unavailable" }); },
    environment: env({ AUTHZ_GRANULAR_ENFORCEMENT: "true" }),
  });
  const decision = await adapter({});
  assert.equal(decision.status, "indeterminate");
  assert.equal(decision.statusCode, 503);
  assert.notEqual(decision.status, "allow");
});

test("display legacy mapping is output bound and incompatible with writes", () => {
  const display = adaptLegacyPrincipal({
    sessionKind: "display", authenticated: true, churchId: "c1", outputId: "projector-a",
  });
  assert.deepEqual(display.grants.map((grant) => grant.capability), ["controller.presentation.view"]);
  assert.equal(display.grants[0].restrictions.outputIds[0], "projector-a");
  assert.equal(evaluateCapability({}).status, "deny");

  const workstation = adaptLegacyPrincipal({
    sessionKind: "workstation", authenticated: true, churchId: "c1", controllerAccess: "full",
    device: { eligible: true },
  });
  assert.equal(workstation.grants.some((grant) => grant.capability === "controller.presentation.operate"), true);
  assert.equal(workstation.grants.some((grant) => grant.capability === "controller.resources.access"), false);
});
