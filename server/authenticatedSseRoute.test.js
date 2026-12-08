import assert from "node:assert/strict";
import test from "node:test";
import {
  createServicesSseEventPolicy,
  createTeamsSseEventPolicy,
} from "./authenticatedSseRoute.js";

test("Teams revision projection excludes Services activity", () => {
  const policy = createTeamsSseEventPolicy(async () => ({ churchId: "church-1" }));
  assert.deepEqual(
    policy.projectEvent({
      type: "stream-revisions",
      revisions: { teams: 3, "service-plans": 8, templates: 2 },
      trusted: true,
      initial: true,
    }),
    {
      type: "stream-revisions",
      revisions: { teams: 3 },
      trusted: true,
      initial: true,
    },
  );
  assert.equal(policy.projectEvent({
    type: "teams-data-changed",
    scope: "service-plans",
    revision: 8,
  }), null);
  assert.deepEqual(policy.projectEvent({
    type: "teams-data-changed",
    scope: "all",
  }), { type: "teams-data-changed", scope: "teams" });
});

test("schedule identifiers are projected only for a broad Teams principal", () => {
  const policy = createTeamsSseEventPolicy(async () => ({ churchId: "church-1" }));
  const event = {
    type: "teams-data-changed",
    scope: "teams",
    scheduleIds: ["schedule-1"],
  };
  assert.deepEqual(
    policy.projectEvent(event, { role: "admin" }),
    { type: "teams-data-changed", scope: "teams", scheduleIds: ["schedule-1"] },
  );
  assert.deepEqual(
    policy.projectEvent(event, { role: "member", permissions: { teams: "view" } }),
    { type: "teams-data-changed", scope: "teams" },
  );
  assert.deepEqual(
    policy.projectEvent({ ...event, scheduleIds: ["a".repeat(201)] }, { role: "admin" }),
    { type: "teams-data-changed", scope: "teams" },
  );
});

test("Services revision projection includes only plan and template activity", () => {
  const policy = createServicesSseEventPolicy(async () => ({ churchId: "church-1" }));
  assert.deepEqual(
    policy.projectEvent({
      type: "stream-revisions",
      revisions: { teams: 3, "service-plans": 8, templates: 2 },
      trusted: true,
      initial: true,
    }),
    {
      type: "stream-revisions",
      revisions: { "service-plans": 8, templates: 2 },
      trusted: true,
      initial: true,
    },
  );
  assert.deepEqual(policy.projectEvent({
    type: "service-plan-templates-invalidated",
    templateId: "private-template-id",
  }), { type: "service-plan-templates-invalidated" });
});
