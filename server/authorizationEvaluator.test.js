import assert from "node:assert/strict";
import test from "node:test";
import {
  AUTHORIZATION_POLICY_VERSION,
  AUTHORIZATION_SCOPE_TYPES,
  CAPABILITY_IDS,
  CAPABILITY_REGISTRY,
  adaptLegacyPrincipal,
  evaluateCapability,
  evaluateCapabilityMove,
  resolveCapabilityAuthorization,
} from "../shared/authorization/index.js";

const churchId = "church-a";
const ownership = {
  churches: { [churchId]: { status: "active" }, "church-b": { status: "active" } },
  teams: {
    media: { churchId, status: "active" },
    worship: { churchId, status: "active" },
    foreign: { churchId: "church-b", status: "active" },
  },
  categories: {
    camera: { teamId: "media", status: "active" },
    audio: { teamId: "media", status: "active" },
    vocal: { teamId: "worship", status: "active" },
    archived: { teamId: "media", status: "archived" },
  },
  positions: {
    cameraOperator: { teamId: "media", categoryId: "camera", status: "active" },
    audioOperator: { teamId: "media", categoryId: "audio", status: "active" },
    uncategorized: { teamId: "media", status: "active" },
  },
  serviceTypes: {
    sunday: { churchId, status: "active" },
    christmas: { churchId, status: "active" },
    foreignService: { churchId: "church-b", status: "active" },
  },
};

const scopeId = {
  church: churchId,
  team: "media",
  category: "camera",
  position: "cameraOperator",
  serviceType: "sunday",
};

const principal = (grants, overrides = {}) => ({
  type: "human",
  authenticated: true,
  churchId,
  userId: "user-1",
  volunteerId: "volunteer-1",
  membership: { churchId, active: true },
  credentialActive: true,
  grants,
  ...overrides,
});

const makeGrant = (capability, type, id = scopeId[type], extras = {}) => ({
  id: `grant-${capability}-${type}-${id ?? "self"}`,
  capability,
  scope: type === "self" ? { type } : { type, id },
  status: "active",
  ...extras,
});

const makeResource = (type, id = scopeId[type], extras = {}) => ({
  churchId,
  scope: type === "self" ? { type } : { type, id },
  ...(type === "self" ? { ownerUserId: "user-1", ownerVolunteerId: "volunteer-1" } : {}),
  ...extras,
});

const evaluate = (input) => evaluateCapability({
  churchId,
  ownership,
  now: Date.parse("2026-12-05T12:00:00.000Z"),
  ...input,
});

test("registry covers the approved authorization domains and scope vocabulary", () => {
  const expected = [
    "church.admin", "church.accounts.manage", "church.memberships.manage", "church.invitations.manage",
    "church.permissions.assign", "church.devices.manage", "church.settings.manage",
    "teams.view", "teams.admin", "teams.roster.view", "teams.participation.manage", "teams.volunteers.manage", "teams.categories.manage",
    "teams.positions.manage", "teams.qualifications.manage", "teams.training.manage", "teams.availability.view",
    "teams.schedule.viewPublished", "teams.schedule.viewDraft", "teams.schedule.assignments.create",
    "teams.schedule.assignments.edit", "teams.schedule.assignments.remove", "teams.schedule.generate",
    "teams.schedule.publish", "teams.schedule.archive", "teams.replacements.manage", "teams.shadows.manage",
    "teams.replacements.invite", "services.plan.view", "services.plan.edit", "services.plan.publish",
    "services.templates.manage", "services.participants.view", "services.participants.manage",
    "services.equipment.manage", "services.operations.plan", "controller.presentation.view",
    "controller.presentation.operate", "controller.presentation.content.edit", "controller.music.edit",
    "controller.library.manage", "controller.resources.access", "controller.liveOutput.control", "boards.view",
    "boards.moderate", "boards.administer", "boards.delete", "notifications.volunteers.send",
    "notifications.schedule.send", "notifications.availability.request", "notifications.replacements.invite",
    "notifications.leadership.send", "notifications.settings.manage", "self.schedule.view",
    "self.availability.manage", "self.assignment.respond", "self.profile.view", "self.profile.edit",
  ].sort();
  assert.deepEqual(CAPABILITY_IDS, expected);
  assert.deepEqual(AUTHORIZATION_SCOPE_TYPES, ["church", "team", "category", "position", "serviceType", "self"]);
  assert.equal(AUTHORIZATION_POLICY_VERSION, "auth-001.3");
  assert.equal(Object.isFrozen(CAPABILITY_REGISTRY["teams.view"].inheritTo.church), true);
  assert.equal(Object.isFrozen(CAPABILITY_REGISTRY["teams.view"].grantScopes), true);
});

const evaluateLegacy = (legacy, capability, resource = makeResource("church")) => {
  const type = legacy.type ?? legacy.sessionKind;
  const adapted = adaptLegacyPrincipal({
    ...legacy,
    churchId: legacy.churchId ?? churchId,
  });
  return evaluate({
    principal: {
      ...adapted,
      authenticated: true,
      credentialActive: true,
      churchId: legacy.churchId ?? churchId,
      ...(type === "human"
        ? { membership: { churchId: legacy.churchId ?? churchId, active: true } }
        : {
            device: {
              churchId: legacy.churchId ?? churchId,
              eligible: true,
              ...(legacy.device || {}),
            },
          }),
    },
    capability,
    resource,
  });
};

test("legacy compatibility matrix preserves effective authorization by principal and permission", () => {
  const admin = { type: "human", role: "admin", appAccess: "full" };
  assert.equal(evaluateLegacy(admin, "boards.delete").status, "allow");
  assert.equal(evaluateLegacy(admin, "teams.schedule.publish").status, "allow");

  for (const access of ["none", "view", "music", "full"]) {
    const human = { type: "human", role: "member", appAccess: access };
    const expected = access !== "none";
    assert.equal(evaluateLegacy(human, "controller.presentation.view").status === "allow", expected, `human ${access} view`);
    assert.equal(evaluateLegacy(human, "controller.presentation.operate").status === "allow", access === "full", `human ${access} operate`);
    assert.equal(evaluateLegacy(human, "controller.music.edit").status === "allow", access === "music" || access === "full", `human ${access} music`);
  }

  const moderator = {
    type: "human", role: "member", appAccess: "none",
    permissions: { boards: { moderate: true } },
  };
  assert.equal(evaluateLegacy(moderator, "boards.view").status, "allow");
  assert.equal(evaluateLegacy(moderator, "boards.moderate").status, "allow");
  for (const capability of ["boards.administer", "boards.delete", "controller.presentation.view", "teams.view", "services.plan.view"]) {
    assert.equal(evaluateLegacy(moderator, capability).status, "deny", `board-only moderator must not receive ${capability}`);
  }

  const fullWorkstation = { type: "workstation", churchId, appAccess: "full", device: { eligible: true } };
  const viewWorkstation = { type: "workstation", churchId, appAccess: "view", device: { eligible: true } };
  assert.equal(evaluateLegacy(fullWorkstation, "controller.presentation.operate").status, "allow");
  assert.equal(evaluateLegacy(viewWorkstation, "controller.presentation.view").status, "allow");
  assert.equal(evaluateLegacy(viewWorkstation, "controller.presentation.operate").status, "deny");
  assert.equal(evaluateLegacy(fullWorkstation, "controller.library.manage").status, "deny");

  const outputBoundDisplay = {
    type: "display", churchId, outputId: "projector-a", device: { eligible: true },
  };
  assert.equal(evaluateLegacy(outputBoundDisplay, "controller.presentation.view", {
    churchId,
    outputId: "projector-a",
    scope: { type: "church", id: churchId },
  }).status, "allow");
  assert.equal(evaluateLegacy(outputBoundDisplay, "controller.presentation.view", {
    churchId,
    outputId: "projector-b",
    scope: { type: "church", id: churchId },
  }).status, "deny");

  const teamsOnly = { type: "human", role: "member", appAccess: "none", permissions: { teams: "view" } };
  assert.equal(evaluateLegacy(teamsOnly, "teams.view").status, "allow");
  assert.equal(evaluateLegacy(teamsOnly, "services.plan.view").status, "deny");
  const scopedTeams = {
    type: "human", role: "member", appAccess: "none",
    permissions: { teamScopes: { media: "edit" } },
  };
  assert.equal(evaluateLegacy(scopedTeams, "teams.schedule.assignments.edit", makeResource("team", "media")).status, "allow");
  assert.equal(evaluateLegacy(scopedTeams, "teams.schedule.assignments.edit", makeResource("team", "worship")).status, "deny");

  const servicesOnly = { type: "human", role: "member", appAccess: "none", permissions: { services: "edit" } };
  assert.equal(evaluateLegacy(servicesOnly, "services.plan.edit").status, "allow");
  assert.equal(evaluateLegacy(servicesOnly, "teams.view").status, "deny");

  const volunteer = { type: "human", role: "member", appAccess: "none", volunteerId: "volunteer-1", userId: "user-1" };
  assert.equal(evaluateLegacy(volunteer, "self.schedule.view", makeResource("self")).status, "allow");
  assert.equal(evaluateLegacy(volunteer, "self.schedule.view", makeResource("self", undefined, { ownerUserId: "other" })).status, "deny");
});

test("generated capability/scope matrix exercises every valid source and inherited target", () => {
  const children = {
    church: [{ type: "team", id: "media" }, { type: "serviceType", id: "sunday" }],
    team: [{ type: "category", id: "camera" }, { type: "position", id: "cameraOperator" }],
    category: [{ type: "position", id: "cameraOperator" }],
    position: [],
    serviceType: [],
    self: [],
  };
  for (const capability of CAPABILITY_IDS) {
    const definition = CAPABILITY_REGISTRY[capability];
    const testedSources = new Set();
    for (const sourceType of definition.grantScopes) {
      const sourceId = sourceType === "self" ? undefined : scopeId[sourceType];
      const sourceGrant = makeGrant(capability, sourceType, sourceId);
      const sourceResource = makeResource(sourceType, sourceId);
      assert.equal(evaluate({ principal: principal([sourceGrant]), capability, resource: sourceResource }).status, "allow",
        `${capability} should work at declared ${sourceType} scope`);
      testedSources.add(sourceType);
      for (const target of children[sourceType]) {
        if (!definition.inheritTo[sourceType]?.includes(target.type)) continue;
        const inheritedGrant = makeGrant(capability, sourceType, sourceId);
        assert.equal(evaluate({
          principal: principal([inheritedGrant]),
          capability,
          resource: makeResource(target.type, target.id),
        }).status, "allow", `${capability} ${sourceType} should inherit to ${target.type}`);
      }
    }
    assert.deepEqual([...testedSources].sort(), [...definition.grantScopes].sort(),
      `${capability} has an untested or undeclared grant scope`);
  }
});

test("generated grants authorize only the exact scope or declared descendants", () => {
  const targets = [
    { type: "church", id: churchId, chain: ["church"] },
    { type: "team", id: "media", chain: ["church", "team"] },
    { type: "category", id: "camera", chain: ["church", "team", "category"] },
    { type: "position", id: "cameraOperator", chain: ["church", "team", "category", "position"] },
    { type: "serviceType", id: "sunday", chain: ["church", "serviceType"] },
    { type: "self", id: undefined, chain: ["church", "self"] },
  ];
  const sourceIds = { church: churchId, team: "media", category: "camera", position: "cameraOperator", serviceType: "sunday" };
  for (const capability of CAPABILITY_IDS) {
    const definition = CAPABILITY_REGISTRY[capability];
    for (const sourceType of definition.grantScopes) {
      const sourceId = sourceIds[sourceType];
      const grant = makeGrant(capability, sourceType, sourceId);
      for (const target of targets) {
        const applies = sourceType === target.type
          ? sourceId === target.id
          : definition.inheritTo[sourceType]?.includes(target.type) === true && target.chain.includes(sourceType);
        const result = evaluate({
          principal: principal([grant]),
          capability,
          resource: makeResource(target.type, target.id),
        });
        assert.equal(result.status === "allow", applies,
          `${capability}: ${sourceType}:${sourceId ?? "self"} -> ${target.type}:${target.id ?? "self"}`);
      }
    }
  }
});

test("grants stay additive without separating capability from scope", () => {
  const grants = [
    makeGrant("teams.schedule.assignments.edit", "category", "camera"),
    makeGrant("teams.schedule.viewDraft", "category", "audio"),
  ];
  assert.equal(evaluate({
    principal: principal(grants),
    capability: "teams.schedule.assignments.edit",
    resource: makeResource("category", "camera"),
  }).status, "allow");
  assert.equal(evaluate({
    principal: principal(grants),
    capability: "teams.schedule.assignments.edit",
    resource: makeResource("category", "audio"),
  }).status, "deny");
});

test("team lead can administer descendants but not another team", () => {
  const grant = makeGrant("teams.schedule.assignments.edit", "team", "media");
  assert.equal(evaluate({ principal: principal([grant]), capability: grant.capability, resource: makeResource("category", "camera") }).status, "allow");
  assert.equal(evaluate({ principal: principal([grant]), capability: grant.capability, resource: makeResource("category", "vocal") }).status, "deny");
});

test("ministry coordinator grants coexist for selected teams only", () => {
  const grants = [
    makeGrant("teams.schedule.assignments.edit", "team", "media"),
    makeGrant("teams.schedule.assignments.edit", "team", "worship"),
  ];
  for (const category of ["camera", "vocal"]) {
    assert.equal(evaluate({ principal: principal(grants), capability: "teams.schedule.assignments.edit", resource: makeResource("category", category) }).status, "allow");
  }
  assert.equal(evaluate({ principal: principal(grants), capability: "teams.schedule.assignments.edit", resource: makeResource("team", "foreign") }).status, "deny");
});

test("category lead gets only its category capability and position descendants", () => {
  const cameraEdit = makeGrant("teams.schedule.assignments.edit", "category", "camera");
  assert.equal(evaluate({ principal: principal([cameraEdit]), capability: cameraEdit.capability, resource: makeResource("position", "cameraOperator") }).status, "allow");
  assert.equal(evaluate({ principal: principal([cameraEdit]), capability: cameraEdit.capability, resource: makeResource("category", "audio") }).status, "deny");
  assert.equal(evaluate({ principal: principal([cameraEdit]), capability: cameraEdit.capability, resource: makeResource("team", "media") }).status, "deny");
});

test("position lead cannot edit sibling positions", () => {
  const grant = makeGrant("teams.schedule.assignments.edit", "position", "cameraOperator");
  assert.equal(evaluate({ principal: principal([grant]), capability: grant.capability, resource: makeResource("position", "cameraOperator") }).status, "allow");
  assert.equal(evaluate({ principal: principal([grant]), capability: grant.capability, resource: makeResource("position", "audioOperator") }).status, "deny");
});

test("schedule generation inherits category authority to its current positions", () => {
  const grant = makeGrant("teams.schedule.generate", "category", "camera");
  assert.equal(evaluate({
    principal: principal([grant]),
    capability: "teams.schedule.generate",
    resource: makeResource("position", "cameraOperator"),
  }).status, "allow");
  assert.equal(evaluate({
    principal: principal([grant]),
    capability: "teams.schedule.generate",
    resource: makeResource("position", "audioOperator"),
  }).status, "deny");
});

test("position leadership ownership binding prevents cross-team transfers", () => {
  const grant = makeGrant("teams.schedule.assignments.edit", "position", "cameraOperator", {
    provenance: { type: "leadership-preset", field: "position-leader", version: 1, actorId: "admin", reference: "camera-lead" },
    scopeBinding: { teamId: "media" },
  });
  assert.equal(evaluate({ principal: principal([grant]), capability: grant.capability, resource: makeResource("position", "cameraOperator") }).status, "allow");
  const movedOwnership = {
    ...ownership,
    positions: { ...ownership.positions, cameraOperator: { teamId: "worship", categoryId: "vocal", status: "active" } },
  };
  assert.equal(evaluate({
    principal: principal([grant]),
    capability: grant.capability,
    resource: { churchId, scope: { type: "position", id: "cameraOperator" } },
    ownership: movedOwnership,
  }).status, "deny");
});

test("service-type grants do not imply Teams access or sibling service types", () => {
  const planner = makeGrant("services.plan.edit", "serviceType", "sunday");
  assert.equal(evaluate({ principal: principal([planner]), capability: planner.capability, resource: makeResource("serviceType", "sunday") }).status, "allow");
  assert.equal(evaluate({ principal: principal([planner]), capability: planner.capability, resource: makeResource("serviceType", "christmas") }).status, "deny");
  assert.equal(evaluate({ principal: principal([planner]), capability: "teams.schedule.assignments.edit", resource: makeResource("team", "media") }).status, "deny");
});

test("service-type restrictions intersect a team grant without widening it", () => {
  const grant = makeGrant("teams.schedule.assignments.edit", "team", "media", {
    restrictions: { serviceTypeIds: ["sunday"] },
  });
  assert.equal(evaluate({ principal: principal([grant]), capability: grant.capability, resource: makeResource("team", "media", { serviceTypeId: "sunday" }) }).status, "allow");
  assert.equal(evaluate({ principal: principal([grant]), capability: grant.capability, resource: makeResource("team", "media", { serviceTypeId: "christmas" }) }).status, "deny");
});

test("board-only moderator remains independent from Controller, Teams and Services", () => {
  const board = makeGrant("boards.moderate", "church", churchId);
  assert.equal(evaluate({ principal: principal([board]), capability: "boards.moderate", resource: makeResource("church") }).status, "allow");
  for (const capability of ["boards.administer", "controller.presentation.operate", "teams.view", "services.plan.view"]) {
    assert.equal(evaluate({ principal: principal([board]), capability, resource: makeResource("church") }).status, "deny", capability);
  }
});

test("presentation operator does not acquire volunteer or church administration authority", () => {
  const grants = [makeGrant("controller.presentation.operate", "church", churchId)];
  assert.equal(evaluate({ principal: principal(grants), capability: "controller.presentation.operate", resource: makeResource("church") }).status, "allow");
  for (const capability of ["church.admin", "self.schedule.view", "teams.schedule.assignments.edit"]) {
    assert.equal(evaluate({ principal: principal(grants), capability, resource: makeResource("church") }).status, "deny", capability);
  }
});

test("church administrator has explicit authority while membership remains active", () => {
  const administrator = principal([makeGrant("church.admin", "church", churchId)]);
  for (const capability of ["church.settings.manage", "teams.schedule.publish", "services.plan.edit", "boards.delete"]) {
    assert.equal(evaluate({ principal: administrator, capability, resource: makeResource("church") }).reasonCode, "CHURCH_ADMIN_AUTHORITY");
  }
  assert.equal(evaluate({ principal: { ...administrator, membership: { churchId, active: false } }, capability: "teams.view", resource: makeResource("church") }).status, "deny");
});

test("self scope requires the authoritative linked identity", () => {
  const grant = makeGrant("self.schedule.view", "self");
  assert.equal(evaluate({ principal: principal([grant]), capability: grant.capability, resource: makeResource("self") }).status, "allow");
  assert.equal(evaluate({ principal: principal([grant]), capability: grant.capability, resource: makeResource("self", undefined, { ownerUserId: "other" }) }).reasonCode, "SELF_IDENTITY_MISMATCH");
});

test("wrong tenant and inconsistent ownership never grant", () => {
  const grant = makeGrant("teams.schedule.assignments.edit", "team", "media");
  assert.equal(evaluate({ principal: principal([grant]), capability: grant.capability, resource: { ...makeResource("team"), churchId: "church-b" } }).reasonCode, "TENANT_MISMATCH");
  assert.equal(evaluate({ principal: principal([grant]), capability: grant.capability, resource: makeResource("category", "camera", { teamId: "worship" }) }).reasonCode, "INCONSISTENT_OWNERSHIP");
  assert.equal(evaluate({ principal: principal([grant]), capability: grant.capability, resource: makeResource("category", "archived") }).reasonCode, "RESOURCE_NOT_FOUND");
});

test("grant expiry, malformed scope, unknown capability, and empty grants deny", () => {
  const expired = makeGrant("teams.view", "church", churchId, { expiresAt: "2026-12-05T12:00:00.000Z" });
  assert.equal(evaluate({ principal: principal([expired]), capability: "teams.view", resource: makeResource("church") }).reasonCode, "GRANT_EXPIRED");
  const malformed = makeGrant("teams.view", "team", "media", { restrictions: { outputIds: ["x"] } });
  assert.equal(evaluate({ principal: principal([malformed]), capability: "teams.view", resource: makeResource("team") }).reasonCode, "MALFORMED_GRANT");
  const unknown = { ...makeGrant("teams.view", "church"), id: "unknown", capability: "future.unregistered" };
  assert.equal(evaluate({ principal: principal([unknown]), capability: "teams.view", resource: makeResource("church") }).reasonCode, "UNKNOWN_CAPABILITY");
  assert.equal(evaluate({ principal: principal([]), capability: "teams.view", resource: makeResource("church") }).reasonCode, "NO_MATCHING_GRANT");
  assert.equal(evaluate({ principal: principal([makeGrant("teams.view", "self")]), capability: "teams.view", resource: makeResource("church") }).reasonCode, "INVALID_SCOPE");
});

test("unknown capabilities, missing context, and missing identity fail safely", () => {
  assert.equal(evaluate({ principal: principal([]), capability: "x", resource: makeResource("church") }).status, "deny");
  assert.equal(evaluate({ principal: principal([]), capability: "teams.view", resource: undefined }).status, "indeterminate");
  assert.equal(evaluateCapability({ principal: principal([]), capability: "teams.view", churchId, resource: makeResource("church"), now: 1 }).status, "indeterminate");
  assert.equal(evaluate({ principal: null, capability: "teams.view", resource: makeResource("church") }).kind, "authentication");
});

test("prototype names, unknown and malformed capability values deterministically deny", () => {
  for (const capability of ["constructor", "toString", "__proto__", "hasOwnProperty", "future.unknown", "", " ", null, 7, {}]) {
    const first = evaluate({ principal: principal([]), capability, resource: makeResource("church") });
    const second = evaluate({ principal: principal([]), capability, resource: makeResource("church") });
    assert.deepEqual(first, second, `capability ${String(capability)} should be deterministic`);
    assert.equal(first.status, "deny", `capability ${String(capability)} should deny`);
    assert.equal(first.reasonCode, "UNKNOWN_CAPABILITY", `capability ${String(capability)} should be unsupported`);
  }
  for (const capability of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    const result = evaluate({
      principal: principal([makeGrant(capability, "church", churchId)]),
      capability: "teams.view",
      resource: makeResource("church"),
    });
    assert.notEqual(result.status, "allow", `grant ${capability} must not be treated as registered`);
  }
});

test("inherited scope-directory properties and malformed IDs cannot establish ownership", () => {
  const inheritedTeams = Object.create({
    constructor: { churchId, status: "active" },
    toString: { churchId, status: "active" },
    __proto__: { churchId, status: "active" },
  });
  const directory = { ...ownership, teams: inheritedTeams };
  for (const id of ["constructor", "toString", "__proto__", "hasOwnProperty", ""]) {
    const result = evaluate({
      principal: principal([makeGrant("teams.view", "team", id)]),
      capability: "teams.view",
      resource: makeResource("team", id),
      ownership: directory,
    });
    assert.notEqual(result.status, "allow", `scope ${id} must not resolve through a prototype`);
  }
});

test("temporary principal/context resolution failures stay indeterminate", async () => {
  const unavailable = await resolveCapabilityAuthorization({
    resolveContext: async () => { throw Object.assign(new Error("network error"), { code: "unavailable" }); },
    request: {},
    capability: "teams.view",
  });
  assert.equal(unavailable.status, "indeterminate");
  const incomplete = await resolveCapabilityAuthorization({
    resolveContext: async () => ({ resolutionStatus: "incomplete" }),
    request: {},
    capability: "teams.view",
  });
  assert.equal(incomplete.status, "indeterminate");

  const unauthenticated = await resolveCapabilityAuthorization({
    resolveContext: async () => { throw Object.assign(new Error("sign in required"), { statusCode: 401 }); },
    request: {},
    capability: "teams.view",
  });
  assert.equal(unauthenticated.status, "deny");
  assert.equal(unauthenticated.kind, "authentication");
  assert.equal(unauthenticated.reasonCode, "AUTHENTICATION_REQUIRED");
});

test("moves require source and destination scope grants on the current graph", () => {
  const sourceCamera = makeGrant("teams.schedule.assignments.edit", "category", "camera");
  const source = makeResource("category", "camera");
  const moveIntoAudio = makeResource("category", "audio");
  const sourceOnly = evaluateCapabilityMove({
    principal: principal([sourceCamera]), capability: sourceCamera.capability, churchId,
    sourceResource: source, destinationResource: moveIntoAudio, ownership,
    now: Date.parse("2026-12-05T12:00:00.000Z"),
  });
  assert.equal(sourceOnly.status, "deny");
  assert.equal(sourceOnly.reasonCode, "MOVE_SCOPE_REQUIRED");
  assert.equal(sourceOnly.sourceReasonCode, "GRANT_MATCH");
  assert.equal(sourceOnly.destinationReasonCode, "NO_MATCHING_GRANT");

  const sourceAndDestination = [sourceCamera, makeGrant(sourceCamera.capability, "category", "audio")];
  const bothSides = evaluateCapabilityMove({
    principal: principal(sourceAndDestination), capability: sourceCamera.capability, churchId,
    sourceResource: source, destinationResource: moveIntoAudio, ownership,
    now: Date.parse("2026-12-05T12:00:00.000Z"),
  });
  assert.equal(bothSides.status, "allow");
  assert.equal(bothSides.reasonCode, "MOVE_SOURCE_AND_DESTINATION_AUTHORIZED");
});
