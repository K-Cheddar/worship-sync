const hierarchy = Object.freeze({
  church: Object.freeze(["team", "category", "position", "serviceType"]),
  team: Object.freeze(["category", "position"]),
  category: Object.freeze(["position"]),
  position: Object.freeze([]),
  serviceType: Object.freeze([]),
  self: Object.freeze([]),
});

const capability = (domain, grantScopes, options = {}) => Object.freeze({
  domain,
  grantScopes: Object.freeze(grantScopes),
  inheritTo: Object.freeze(options.inheritTo ?? {}),
  serviceTypeRestriction: options.serviceTypeRestriction === true,
  outputRestriction: options.outputRestriction === true,
  principalTypes: Object.freeze(options.principalTypes ?? ["human"]),
});

const deepFreeze = (value) => {
  if (!value || typeof value !== "object") return value;
  Object.values(value).forEach(deepFreeze);
  if (!Object.isFrozen(value)) Object.freeze(value);
  return value;
};

const organizational = ["church", "team", "category", "position"];
const descendants = {
  church: ["team", "category", "position"],
  team: ["category", "position"],
  category: ["position"],
};
const teamScopes = Object.freeze({
  church: ["team", "category", "position"],
  team: ["category", "position"],
  category: ["position"],
});
const serviceScopes = Object.freeze({ church: ["serviceType"] });
const sessionScopes = Object.freeze({ church: ["serviceType"] });
const definitions = {
  "church.admin": capability("church", ["church"]),
  "church.accounts.manage": capability("church", ["church"]),
  "church.memberships.manage": capability("church", ["church"]),
  "church.invitations.manage": capability("church", ["church"]),
  "church.permissions.assign": capability("church", ["church"]),
  "church.devices.manage": capability("church", ["church"]),
  "church.settings.manage": capability("church", ["church"]),

  "teams.view": capability("teams", organizational, { inheritTo: descendants }),
  "teams.admin": capability("teams", ["church", "team"], { inheritTo: { church: ["team"] } }),
  "teams.roster.view": capability("teams", organizational, { inheritTo: descendants }),
  "teams.participation.manage": capability("teams", organizational, { inheritTo: descendants }),
  "teams.volunteers.manage": capability("teams", ["church", "team"], { inheritTo: { church: ["team"] } }),
  "teams.categories.manage": capability("teams", ["church", "team"], { inheritTo: { church: ["team"] } }),
  "teams.positions.manage": capability("teams", ["church", "team"], { inheritTo: { church: ["team"] } }),
  "teams.qualifications.manage": capability("teams", organizational, { inheritTo: descendants }),
  "teams.training.manage": capability("teams", organizational, { inheritTo: descendants }),
  "teams.availability.view": capability("teams", organizational, {
    inheritTo: descendants,
    serviceTypeRestriction: true,
  }),
  "teams.schedule.viewPublished": capability("teams", organizational, {
    inheritTo: descendants,
    serviceTypeRestriction: true,
  }),
  "teams.schedule.viewDraft": capability("teams", organizational, {
    inheritTo: descendants,
    serviceTypeRestriction: true,
  }),
  "teams.schedule.assignments.create": capability("teams", organizational, {
    inheritTo: descendants,
    serviceTypeRestriction: true,
  }),
  "teams.schedule.assignments.edit": capability("teams", organizational, {
    inheritTo: descendants,
    serviceTypeRestriction: true,
  }),
  "teams.schedule.assignments.remove": capability("teams", organizational, {
    inheritTo: descendants,
    serviceTypeRestriction: true,
  }),
  "teams.schedule.generate": capability("teams", ["church", "team", "category", "position"], {
    inheritTo: { church: ["team", "category", "position"], team: ["category", "position"], category: ["position"] },
    serviceTypeRestriction: true,
  }),
  "teams.schedule.publish": capability("teams", ["church", "team"], {
    inheritTo: { church: ["team"] },
    serviceTypeRestriction: true,
  }),
  "teams.schedule.archive": capability("teams", ["church", "team"], {
    inheritTo: { church: ["team"] },
    serviceTypeRestriction: true,
  }),
  "teams.replacements.manage": capability("teams", organizational, {
    inheritTo: descendants,
    serviceTypeRestriction: true,
  }),
  "teams.shadows.manage": capability("teams", organizational, { inheritTo: descendants }),
  "teams.replacements.invite": capability("teams", organizational, {
    inheritTo: descendants,
    serviceTypeRestriction: true,
  }),

  "services.plan.view": capability("services", ["church", "serviceType"], {
    inheritTo: serviceScopes,
    principalTypes: ["human", "workstation"],
  }),
  "services.plan.edit": capability("services", ["church", "serviceType"], {
    inheritTo: serviceScopes,
    principalTypes: ["human", "workstation"],
  }),
  "services.plan.publish": capability("services", ["church", "serviceType"], {
    inheritTo: serviceScopes,
    principalTypes: ["human", "workstation"],
  }),
  "services.templates.manage": capability("services", ["church", "serviceType"], {
    inheritTo: serviceScopes,
    principalTypes: ["human", "workstation"],
  }),
  "services.participants.view": capability("services", ["church", "serviceType"], {
    inheritTo: serviceScopes,
    principalTypes: ["human", "workstation"],
  }),
  "services.participants.manage": capability("services", ["church", "serviceType"], {
    inheritTo: serviceScopes,
    principalTypes: ["human", "workstation"],
  }),
  "services.equipment.manage": capability("services", ["church", "serviceType"], {
    inheritTo: serviceScopes,
    principalTypes: ["human", "workstation"],
  }),
  "services.operations.plan": capability("services", ["church", "serviceType"], {
    inheritTo: serviceScopes,
    principalTypes: ["human", "workstation"],
  }),

  "controller.presentation.view": capability("controller", ["church"], {
    principalTypes: ["human", "workstation", "display"],
    outputRestriction: true,
  }),
  "controller.presentation.operate": capability("controller", ["church", "serviceType"], {
    inheritTo: sessionScopes,
    serviceTypeRestriction: true,
    principalTypes: ["human", "workstation"],
  }),
  "controller.presentation.content.edit": capability("controller", ["church"], {
    principalTypes: ["human", "workstation"],
  }),
  "controller.music.edit": capability("controller", ["church"], {
    principalTypes: ["human"],
  }),
  "controller.library.manage": capability("controller", ["church"], {
    principalTypes: ["human"],
  }),
  "controller.resources.access": capability("controller", ["church"], {
    principalTypes: ["human"],
  }),
  "controller.liveOutput.control": capability("controller", ["church", "serviceType"], {
    inheritTo: sessionScopes,
    serviceTypeRestriction: true,
    principalTypes: ["human", "workstation"],
  }),

  "boards.view": capability("boards", ["church"], { principalTypes: ["human", "workstation"] }),
  "boards.moderate": capability("boards", ["church"], { principalTypes: ["human", "workstation"] }),
  "boards.administer": capability("boards", ["church"], { principalTypes: ["human", "workstation"] }),
  "boards.delete": capability("boards", ["church"], { principalTypes: ["human"] }),

  "notifications.volunteers.send": capability("notifications", organizational, { inheritTo: descendants }),
  "notifications.schedule.send": capability("notifications", organizational, {
    inheritTo: descendants,
    serviceTypeRestriction: true,
  }),
  "notifications.availability.request": capability("notifications", organizational, {
    inheritTo: descendants,
    serviceTypeRestriction: true,
  }),
  "notifications.replacements.invite": capability("notifications", organizational, {
    inheritTo: descendants,
    serviceTypeRestriction: true,
  }),
  "notifications.leadership.send": capability("notifications", organizational, { inheritTo: descendants }),
  "notifications.settings.manage": capability("notifications", ["church", "team"], {
    inheritTo: { church: ["team"] },
  }),

  "self.schedule.view": capability("self", ["self"]),
  "self.availability.manage": capability("self", ["self"]),
  "self.assignment.respond": capability("self", ["self"]),
  "self.profile.view": capability("self", ["self"]),
  "self.profile.edit": capability("self", ["self"]),
};

export const CAPABILITY_REGISTRY = deepFreeze(definitions);
export const CAPABILITY_IDS = Object.freeze(Object.keys(CAPABILITY_REGISTRY).sort());
export const AUTHORIZATION_SCOPE_TYPES = Object.freeze([
  "church",
  "team",
  "category",
  "position",
  "serviceType",
  "self",
]);
export const AUTHORIZATION_SCOPE_HIERARCHY = hierarchy;

export const getCapabilityDefinition = (capabilityId) =>
  typeof capabilityId === "string" && Object.hasOwn(CAPABILITY_REGISTRY, capabilityId)
    ? CAPABILITY_REGISTRY[capabilityId]
    : null;
