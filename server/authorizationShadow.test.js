import assert from "node:assert/strict";
import test from "node:test";
import { createAuthorizationAdapter } from "./authorizationAdapter.js";
import {
  createAuthorizationShadowRecorder,
  createLegacyShadowEvaluator,
} from "./authorizationShadow.js";

const churchId = "church-private-id";
const churchResource = { churchId, scope: { type: "church", id: churchId } };
const completeOwnership = {
  churches: { [churchId]: { status: "active" } },
  teams: {},
  categories: {},
  positions: {},
  serviceTypes: {},
};
const completeHuman = {
  type: "human",
  authenticated: true,
  credentialActive: true,
  churchId,
  membership: { churchId, active: true },
  role: "member",
  appAccess: "none",
  permissions: {},
};

test("shadow evaluation returns indeterminate when authorization facts are missing", async () => {
  const events = [];
  const recorder = createAuthorizationShadowRecorder({ enabled: true, logger: (event) => events.push(event) });
  const evaluate = createLegacyShadowEvaluator({ enabled: true, recorder, route: "teams.test" });
  const result = await evaluate({
    principal: { type: "human", churchId },
    churchId,
    capability: "teams.view",
    legacyDecision: true,
  });

  assert.equal(result.status, "indeterminate");
  assert.equal(result.reasonCode, "AUTHORIZATION_CONTEXT_INCOMPLETE");
  assert.equal(events.length, 1);
  assert.equal(events[0].event, "authorization_shadow_unavailable");
  assert.equal(events[0].classification, "comparison_unavailable");
  assert.equal(events[0].legacy, "allow");
  assert.notEqual(events[0].churchRef, churchId);
});

test("shadow evaluation uses explicitly supplied ownership and records only definite mismatches", async () => {
  const events = [];
  const recorder = createAuthorizationShadowRecorder({ enabled: true, logger: (event) => events.push(event) });
  const evaluate = createLegacyShadowEvaluator({ enabled: true, recorder, route: "teams.test" });
  const result = await evaluate({
    principal: completeHuman,
    churchId,
    capability: "teams.view",
    legacyDecision: true,
    resource: churchResource,
    ownership: completeOwnership,
  });

  assert.equal(result.status, "deny");
  assert.equal(events.length, 1);
  assert.equal(events[0].event, "authorization_shadow_mismatch");
  assert.equal(events[0].classification, "policy_mismatch");
  assert.equal(events[0].legacy, "allow");
  assert.equal(events[0].granular, "deny");
  assert.notEqual(events[0].churchRef, churchId);
  assert.equal(JSON.stringify(events).includes(churchId), false);
});

test("shadow diagnostics are bounded and deduplicated for both mismatches and unavailable context", () => {
  const events = [];
  let now = 100;
  const recorder = createAuthorizationShadowRecorder({
    enabled: true,
    logger: (event) => events.push(event),
    now: () => now,
    dedupeMs: 50,
    maxKeys: 2,
  });
  const mismatch = {
    legacyDecision: true,
    authorization: { status: "deny", reasonCode: "NO_MATCHING_GRANT" },
    capability: "teams.view",
    churchId,
    principalType: "human",
    route: "teams.test",
  };
  const unavailable = {
    ...mismatch,
    authorization: { status: "indeterminate", reasonCode: "RESOURCE_CONTEXT_INCOMPLETE" },
  };
  assert.equal(recorder.record(mismatch), true);
  assert.equal(recorder.record(mismatch), false);
  assert.equal(recorder.record(unavailable), true);
  assert.equal(recorder.getSize(), 2);
  now += 51;
  assert.equal(recorder.record(mismatch), true);
  assert.equal(recorder.getSize(), 2);
  assert.equal(events.length, 3);
  assert.equal(events[1].event, "authorization_shadow_unavailable");
});

test("shadow-only adapter returns the legacy decision without waiting for context reads", async () => {
  let finishResolution;
  const pendingResolution = new Promise((resolve) => { finishResolution = resolve; });
  const events = [];
  const adapter = createAuthorizationAdapter({
    capability: "teams.view",
    route: "teams.test",
    authorizeLegacy: async () => true,
    resolveContext: () => pendingResolution,
    environment: { NODE_ENV: "test", AUTHZ_SHADOW_MODE: "true" },
    recorder: { record: (event) => events.push(event) },
  });

  const decision = await Promise.race([
    adapter({}).then((value) => ({ value })),
    new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), 50)),
  ]);
  assert.equal(decision.timedOut, undefined);
  assert.equal(decision.value.status, "allow");

  finishResolution({
    principal: completeHuman,
    churchId,
    resource: churchResource,
    ownership: completeOwnership,
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(events.length, 1);
});
