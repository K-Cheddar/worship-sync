const legacyLevels = new Set(["none", "view", "music", "full"]);

const grant = (id, capability, scope, restrictions) => ({
  id,
  capability,
  scope,
  status: "active",
  ...(restrictions ? { restrictions } : {}),
});

/**
 * Translate an already-resolved legacy bootstrap/membership into scoped grants.
 * This adapter does not validate ownership; the evaluator validates every
 * translated scope against its authoritative directory before use.
 */
export const mapLegacyPrincipalToGrants = (legacy = {}) => {
  const grants = [];
  let sequence = 0;
  const add = (capability, scope = { type: "church", id: legacy.churchId }, restrictions) => {
    sequence += 1;
    grants.push(grant(`legacy-${sequence}`, capability, scope, restrictions));
  };
  const churchScope = { type: "church", id: legacy.churchId };
  const type = legacy.type ?? legacy.sessionKind;
  const permissions = legacy.permissions ?? {};
  const controllerAccessRaw = legacy.controllerAccess ?? legacy.appAccess ?? legacy.access;
  const controllerAccess = legacyLevel(controllerAccessRaw);

  if (type === "human" && legacy.role === "admin") {
    add("church.admin", churchScope);
    add("boards.view", churchScope);
    add("boards.moderate", churchScope);
    add("boards.administer", churchScope);
    return grants;
  }

  if (type === "display") {
    if (legacy.outputId) {
      add("controller.presentation.view", churchScope, { outputIds: [legacy.outputId] });
    }
    return grants;
  }

  if (type === "human" || type === "workstation") {
    const eligibleWorkstation = type !== "workstation" || legacy.device?.eligible === true;
    if (eligibleWorkstation && controllerAccess === "full") {
      add("controller.presentation.view");
      add("controller.presentation.operate");
      add("controller.presentation.content.edit");
      add("controller.liveOutput.control");
      // The approved legacy policy grants Board moderation and administration
      // to human Full operators and eligible paired Full workstations. The
      // separate human-only boards.delete capability is not implied here.
      add("boards.view", churchScope);
      add("boards.moderate", churchScope);
      add("boards.administer", churchScope);
      if (type === "human") {
        add("controller.library.manage");
        add("controller.music.edit");
        add("controller.resources.access");
      }
    } else if (type === "human" && controllerAccess === "music") {
      add("controller.presentation.view");
      add("controller.music.edit");
      add("controller.resources.access");
    } else if (type === "human" && controllerAccess === "view") {
      add("controller.presentation.view");
      add("controller.resources.access");
    } else if (type === "workstation" && eligibleWorkstation && controllerAccess === "view") {
      add("controller.presentation.view");
    }

    // Explicit Board moderation remains independent of Controller, Teams,
    // and Services permissions.
    const boardAccess = legacy.boardAccess;
    if (boardAccess?.moderate === true ||
        (type === "human" && permissions.boards?.moderate === true)) {
      add("boards.view");
      add("boards.moderate");
    }
    if (boardAccess?.administer === true) {
      add("boards.view");
      add("boards.administer");
      if (type === "human") add("boards.delete");
    }

    const teamCapabilities = [
      "teams.view",
      "teams.roster.view",
      "teams.participation.manage",
      "teams.volunteers.manage",
      "teams.categories.manage",
      "teams.positions.manage",
      "teams.qualifications.manage",
      "teams.training.manage",
      "teams.availability.view",
      "teams.schedule.viewPublished",
      "teams.schedule.viewDraft",
      "teams.schedule.assignments.create",
      "teams.schedule.assignments.edit",
      "teams.schedule.assignments.remove",
      "teams.schedule.generate",
      "teams.schedule.publish",
      "teams.schedule.archive",
      "teams.replacements.manage",
      "teams.shadows.manage",
      "teams.replacements.invite",
      "notifications.volunteers.send",
      "notifications.schedule.send",
      "notifications.availability.request",
      "notifications.replacements.invite",
      "notifications.leadership.send",
    ];
    const teamViewCapabilities = [
      "teams.view",
      "teams.roster.view",
      "teams.schedule.viewPublished",
      "teams.availability.view",
    ];
    const globalTeamLevel = permissions.teams === "edit" ? "edit" : permissions.teams;
    if (globalTeamLevel === "edit" || globalTeamLevel === "view") {
      for (const capability of globalTeamLevel === "edit" ? teamCapabilities : teamViewCapabilities) {
        add(capability, churchScope);
      }
    }
    if (permissions.teams === "edit") add("teams.admin", churchScope);

    const teamScopes = permissions.teamScopes;
    if (teamScopes && typeof teamScopes === "object" && !Array.isArray(teamScopes)) {
      for (const [teamId, level] of Object.entries(teamScopes)) {
        if (!teamId || !["view", "edit"].includes(level)) continue;
        const scope = { type: "team", id: teamId };
        for (const capability of level === "edit" ? teamCapabilities : teamViewCapabilities) {
          add(capability, scope);
        }
        if (level === "edit") add("teams.admin", scope);
      }
    }
    if (Array.isArray(legacy.memberTeamIds)) {
      for (const teamId of new Set(legacy.memberTeamIds.filter((id) => hasLegacyId(id)))) {
        add("teams.view", { type: "team", id: teamId });
        add("teams.roster.view", { type: "team", id: teamId });
        add("teams.schedule.viewPublished", { type: "team", id: teamId });
      }
    }

    if (permissions.services === "view" || permissions.services === "edit") {
      for (const capability of ["services.plan.view", "services.participants.view"]) {
        add(capability, churchScope);
      }
      if (permissions.services === "edit") {
        for (const capability of [
          "services.plan.edit",
          "services.plan.publish",
          "services.templates.manage",
          "services.participants.manage",
          "services.equipment.manage",
          "services.operations.plan",
        ]) add(capability, churchScope);
      }
    }

    if (type === "human" && legacy.volunteerId) {
      for (const capability of [
        "self.schedule.view",
        "self.availability.manage",
        "self.assignment.respond",
        "self.profile.view",
        "self.profile.edit",
      ]) add(capability, { type: "self" });
    }
  }

  return grants;
};

const legacyLevel = (value) => {
  if (value === "member") return "none";
  return legacyLevels.has(value) ? value : "none";
};

const hasLegacyId = (value) => typeof value === "string" && value.trim().length > 0;

export const adaptLegacyPrincipal = (legacy = {}) => ({
  ...legacy,
  type: legacy.type ?? legacy.sessionKind,
  grants: mapLegacyPrincipalToGrants(legacy),
});
