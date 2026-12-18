import assert from "node:assert/strict";
import test from "node:test";
import {
  legacyMembershipPermissionIssues,
  mapLegacyMembershipToDurableGrants,
} from "./authorizationGrantMigration.js";
import { mapLegacyPrincipalToGrants } from "../shared/authorization/legacyCompatibility.js";

const churchId = "auth004-map-church";
const ownership = {
  churches: { [churchId]: { churchId, status: "active" } },
  teams: {
    camera: { teamId: "camera", churchId, status: "active" },
    audio: { teamId: "audio", churchId, status: "active" },
  },
  categories: {},
  positions: {},
  serviceTypes: {},
};
const membership = (id, values = {}) => ({
  membershipId: id,
  churchId,
  userId: `user-${id}`,
  role: "member",
  controllerAccess: "none",
  permissions: { teams: "none", services: "none", teamScopes: {} },
  status: "active",
  ...values,
});
const map = (value) => mapLegacyMembershipToDurableGrants({ membership: value, ownership, now: "2026-12-09T12:00:00.000Z" });
const capabilities = (result) => result.grants.map((grant) => grant.capability);

test("ordinary membership receives no implicit management grant", () => {
  const result = map(membership("ordinary"));
  assert.deepEqual(result.issues, []);
  assert.deepEqual(capabilities(result), []);
});

test("administrator role maps reserved church authority and preserves approved Board authority", () => {
  const result = map(membership("admin", { role: "admin" }));
  assert.deepEqual(new Set(capabilities(result)), new Set([
    "church.admin", "boards.view", "boards.moderate", "boards.administer",
  ]));
  assert.deepEqual(result.grants[0].scope, { type: "church", id: churchId });
});

test("global and team-scoped Teams permissions retain separate scopes and view cannot write", () => {
  const globalEdit = map(membership("global-edit", { permissions: { teams: "edit", services: "none", teamScopes: {} } }));
  assert.equal(globalEdit.grants.every((grant) => grant.scope.type === "church"), true);
  assert.equal(capabilities(globalEdit).includes("teams.schedule.assignments.edit"), true);
  assert.equal(capabilities(globalEdit).includes("teams.schedule.publish"), true);

  const globalView = map(membership("global-view", { permissions: { teams: "view", services: "none", teamScopes: {} } }));
  assert.equal(capabilities(globalView).includes("teams.view"), true);
  assert.equal(capabilities(globalView).includes("teams.schedule.viewPublished"), true);
  assert.equal(capabilities(globalView).some((capability) => /manage|edit|create|remove|publish|generate/.test(capability)), false);

  const teamScoped = map(membership("team-scoped", { permissions: {
    teams: "none", services: "none", teamScopes: { camera: "edit", audio: "view" },
  } }));
  assert.equal(teamScoped.grants.filter((grant) => grant.scope.type === "team" && grant.scope.id === "camera")
    .some((grant) => grant.capability === "teams.schedule.assignments.edit"), true);
  assert.equal(teamScoped.grants.filter((grant) => grant.scope.type === "team" && grant.scope.id === "audio")
    .some((grant) => grant.capability === "teams.schedule.assignments.edit"), false);
  assert.deepEqual(teamScoped.invalidGrants, []);
});

test("Services, Controller, and Board grants remain independent", () => {
  const services = map(membership("services", { permissions: { teams: "none", services: "view", teamScopes: {} } }));
  assert.deepEqual(new Set(capabilities(services)), new Set(["services.plan.view", "services.participants.view"]));

  const music = map(membership("music", { controllerAccess: "music" }));
  assert.equal(capabilities(music).includes("controller.music.edit"), true);
  assert.equal(capabilities(music).includes("controller.presentation.operate"), false);
  assert.equal(capabilities(music).some((capability) => capability.startsWith("boards.")), false);

  const board = map(membership("board", { permissions: {
    teams: "none", services: "none", teamScopes: {}, boards: { moderate: true },
  } }));
  assert.deepEqual(new Set(capabilities(board)), new Set(["boards.view", "boards.moderate"]));
});

test("Controller Full retains approved Board moderation and administration grants", () => {
  const result = map(membership("controller-full", { controllerAccess: "full" }));
  assert.deepEqual(new Set(capabilities(result).filter((capability) => capability.startsWith("boards."))),
    new Set(["boards.view", "boards.moderate", "boards.administer"]));
  assert.deepEqual(result.knownDifferences, []);
  assert.equal(capabilities(result).includes("boards.delete"), false);
});

test("only eligible paired Full workstations receive Board authority", () => {
  const workstation = mapLegacyPrincipalToGrants({
    type: "workstation", churchId, controllerAccess: "full", device: { eligible: true },
  }).map((grant) => grant.capability);
  assert.deepEqual(new Set(workstation.filter((capability) => capability.startsWith("boards."))),
    new Set(["boards.view", "boards.moderate", "boards.administer"]));
  const ineligible = mapLegacyPrincipalToGrants({
    type: "workstation", churchId, controllerAccess: "full", device: { eligible: false },
  }).map((grant) => grant.capability);
  assert.equal(ineligible.some((capability) => capability.startsWith("boards.")), false);
  const ordinaryController = map(membership("controller-view", { controllerAccess: "view" }));
  assert.equal(capabilities(ordinaryController).some((capability) => capability.startsWith("boards.")), false);
});

test("invalid role and scope permissions are surfaced rather than normalized into authority", () => {
  assert.deepEqual(legacyMembershipPermissionIssues(membership("missing-role", { role: undefined }))
    .includes("missing-or-invalid-role"), true);
  const invalid = membership("malformed-scope", { permissions: {
    teams: "none", services: "none", teamScopes: { "missing/team": "edit" },
  } });
  assert.equal(legacyMembershipPermissionIssues(invalid).includes("invalid-team-scope-permission"), true);
});
