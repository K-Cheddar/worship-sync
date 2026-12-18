import assert from "node:assert/strict";
import test from "node:test";
import {
  projectMembershipForLegacyEndpoints,
  resolveMembershipAuthorizationGrants,
  resolveMembershipAuthorizationState,
} from "../shared/authorization/membershipState.js";

const churchId = "membership-state-church";
const church = { churchId, status: "active" };
const adminGrant = {
  id: "church-admin",
  capability: "church.admin",
  scope: { type: "church", id: churchId },
  status: "active",
  grantRevision: 1,
  provenance: { type: "administrator", actorId: "admin-user" },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  createdBy: "admin-user",
  updatedBy: "admin-user",
};
const grantState = {
  version: 1,
  source: "grant-authoritative",
  grantSchemaVersion: 1,
  migrationVersion: 1,
  updatedAt: "2026-01-01T00:00:00.000Z",
  updatedBy: "admin-user",
};

test("missing state remains legacy-authoritative and prepared grants are inert", () => {
  const legacy = {
    churchId,
    role: "member",
    status: "active",
    permissions: { teams: "view" },
    authorizationGrants: [{ id: "ignored", capability: "teams.admin", scope: { type: "church", id: churchId }, status: "active" }],
  };
  const implicit = resolveMembershipAuthorizationState(legacy);
  assert.deepEqual({ valid: implicit.valid, source: implicit.source, implicit: implicit.implicit }, {
    valid: true, source: "legacy-authoritative", implicit: true,
  });
  const prepared = resolveMembershipAuthorizationGrants({ membership: {
    ...legacy,
    authorizationState: {
      version: 1,
      source: "shadow-prepared",
      grantSchemaVersion: 1,
      migrationVersion: 1,
      preparedPermissionRevision: 2,
      preparedSourceFingerprint: "a".repeat(64),
      preparedAt: "2026-01-01T00:00:00.000Z",
      preparedBy: "system:migration",
    },
  } });
  assert.equal(prepared.valid, true);
  assert.equal(prepared.source, "shadow-prepared");
  assert.deepEqual(prepared.grants.map((grant) => grant.capability), ["teams.view", "teams.roster.view", "teams.schedule.viewPublished", "teams.availability.view"]);
});

test("grant-authoritative membership ignores stale legacy fields and never unions them", () => {
  const membership = {
    churchId,
    role: "member",
    status: "active",
    permissions: { teams: "edit", services: "edit" },
    controllerAccess: "full",
    authorizationState: grantState,
    authorizationGrants: [{ id: "services-view", capability: "services.plan.view", scope: { type: "church", id: churchId }, status: "active" }],
  };
  const selected = resolveMembershipAuthorizationGrants({ membership });
  assert.equal(selected.valid, true);
  assert.equal(selected.source, "grant-authoritative");
  assert.deepEqual(selected.grants.map((grant) => grant.capability), ["services.plan.view"]);
  const projection = projectMembershipForLegacyEndpoints({ membership, church });
  assert.equal(projection.valid, true);
  assert.equal(projection.membership.role, "member");
  assert.equal(projection.membership.permissions.teams, "none");
  assert.equal(projection.membership.permissions.services, "none");
  assert.equal(projection.membership.controllerAccess, "none");
});

test("a valid reserved church administrator grant safely projects the legacy admin role", () => {
  const projection = projectMembershipForLegacyEndpoints({
    church,
    membership: {
      churchId,
      role: "member",
      status: "active",
      permissions: { teams: "none", services: "none" },
      authorizationState: grantState,
      authorizationGrants: [adminGrant],
    },
  });
  assert.equal(projection.valid, true);
  assert.equal(projection.membership.role, "admin");
  assert.equal(projection.membership.permissions.teams, "edit");
  assert.equal(projection.membership.permissions.services, "edit");
});

test("grant-authoritative state fails closed without a grant set", () => {
  const selected = resolveMembershipAuthorizationGrants({
    membership: { churchId, status: "active", authorizationState: grantState },
  });
  assert.equal(selected.valid, false);
  assert.equal(selected.reasonCode, "INVALID_AUTHORIZATION_GRANTS");
});
