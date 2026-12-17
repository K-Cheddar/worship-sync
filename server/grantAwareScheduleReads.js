import { evaluateCapability } from "../shared/authorization/evaluator.js";
import {
  resolveMembershipAuthorizationGrants,
  resolveMembershipAuthorizationState,
} from "../shared/authorization/membershipState.js";

export const SCHEDULE_READ_CAPABILITIES = Object.freeze([
  "teams.schedule.viewPublished",
  "teams.schedule.viewDraft",
]);

export const SCHEDULE_EFFECTIVE_CAPABILITIES = Object.freeze([
  "teams.view",
  "teams.roster.view",
  "teams.availability.view",
  ...SCHEDULE_READ_CAPABILITIES,
  "teams.schedule.assignments.create",
  "teams.schedule.assignments.edit",
  "teams.schedule.assignments.remove",
  "teams.schedule.generate",
  "teams.schedule.publish",
  "teams.schedule.archive",
  "teams.replacements.manage",
  "teams.shadows.manage",
]);

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isActive = (value) => isRecord(value) && value.status !== "archived" && value.status !== "deleted" &&
  value.status !== "inactive" && !value.archivedAt && !value.deletedAt && value.active !== false;
const keyBy = (rows, key) => Object.fromEntries((Array.isArray(rows) ? rows : [])
  .filter((row) => isRecord(row) && typeof row[key] === "string")
  .map((row) => [row[key], row]));
const capabilityMap = (evaluator, resource) => Object.fromEntries(SCHEDULE_EFFECTIVE_CAPABILITIES.map((capability) => [
  capability,
  evaluator(capability, resource).status === "allow",
]));
const hasScheduleRead = (capabilities) => SCHEDULE_READ_CAPABILITIES.some((capability) => capabilities?.[capability] === true);

const createScopeResource = ({ churchId, teamId, scope, position }) => ({
  churchId,
  teamId,
  ...(scope.type === "category" ? { categoryId: scope.id } : {}),
  ...(scope.type === "position" ? {
    positionId: scope.id,
    ...(position?.categoryId ? { categoryId: position.categoryId } : {}),
  } : {}),
  scope,
});

/**
 * Resolve schedule read capabilities from the persisted grant-authoritative
 * membership and the current stable team/category/position directory.
 * Legacy-authoritative memberships deliberately return null and keep using
 * their existing Teams permission projection.
 */
export const resolveGrantAwareScheduleAccess = ({
  bootstrap,
  membership,
  churchId,
  teams = [],
  teamCategories = [],
  positions = [],
  serviceTypes = [],
  schedules = [],
  now = Date.now(),
} = {}) => {
  const state = resolveMembershipAuthorizationState(membership);
  if (!state.valid) {
    return { status: "unavailable", reasonCode: state.reasonCode || "INVALID_AUTHORIZATION_STATE" };
  }
  if (state.source !== "grant-authoritative") return null;
  if (!Array.isArray(membership.authorizationGrants)) {
    return { status: "unavailable", reasonCode: "INVALID_AUTHORIZATION_GRANTS" };
  }

  const resolved = resolveMembershipAuthorizationGrants({ membership });
  if (!resolved.valid || resolved.source !== "grant-authoritative") {
    return { status: "unavailable", reasonCode: resolved.reasonCode || "INVALID_AUTHORIZATION_GRANTS" };
  }

  const activeTeams = (Array.isArray(teams) ? teams : []).filter((team) =>
    isActive(team) && team.churchId === churchId && (team.teamId || team.id),
  ).map((team) => ({ ...team, teamId: team.teamId || team.id }));
  const activeTeamIds = new Set(activeTeams.map((team) => team.teamId));
  const activeCategories = (Array.isArray(teamCategories) ? teamCategories : []).filter((category) =>
    isActive(category) && category.churchId === churchId && activeTeamIds.has(category.teamId),
  );
  const activePositions = (Array.isArray(positions) ? positions : []).filter((position) =>
    isActive(position) && position.churchId === churchId && activeTeamIds.has(position.teamId),
  );
  const churchStatus = bootstrap?.churchStatus || "active";
  const ownership = {
    churches: { [churchId]: { churchId, status: churchStatus } },
    teams: keyBy(activeTeams, "teamId"),
    categories: keyBy(activeCategories, "categoryId"),
    positions: keyBy(activePositions, "positionId"),
    serviceTypes: keyBy(serviceTypes, "serviceTypeId"),
  };
  const principal = {
    type: "human",
    authenticated: true,
    credentialActive: bootstrap?.credentialActive === true,
    churchId,
    userId: bootstrap?.user?.uid,
    membership: {
      membershipId: membership.membershipId || membership.id,
      churchId,
      active: membership.status === "active",
    },
    grants: resolved.grants,
  };
  const evaluate = (capability, resource) => evaluateCapability({
    principal,
    capability,
    churchId,
    resource,
    ownership,
    now,
  });
  const evaluateScopeCapability = ({ capability, teamId, scope, serviceTypeId } = {}) => {
    const position = scope?.type === "position"
      ? activePositions.find((row) => row.positionId === scope.id && row.teamId === teamId)
      : null;
    const resource = createScopeResource({ churchId, teamId, scope, position });
    return evaluate(capability, {
      ...resource,
      ...(typeof serviceTypeId === "string" ? { serviceTypeId } : {}),
    });
  };
  const evaluateSchedule = (schedule, capability) => {
    if (!isRecord(schedule) || !activeTeamIds.has(schedule.teamId)) {
      return { allowed: false, allowedOccurrenceIds: [], scopedPositionIdsByOccurrenceId: {} };
    }
    const teamResource = {
      churchId,
      teamId: schedule.teamId,
      scope: { type: "team", id: schedule.teamId },
    };
    const scheduleOccurrences = Array.isArray(schedule.occurrences) ? schedule.occurrences : [];
    const evaluatedOccurrences = scheduleOccurrences.map((occurrence) => {
      const serviceTypeId = typeof occurrence?.serviceTypeId === "string"
        ? occurrence.serviceTypeId
        : undefined;
      const resourceFor = (resource) => ({ ...resource, ...(serviceTypeId ? { serviceTypeId } : {}) });
      const teamAllowed = evaluate(capability, resourceFor(teamResource)).status === "allow";
      const requiredPositionIds = new Set((Array.isArray(occurrence?.positionRequirements)
        ? occurrence.positionRequirements
        : []).map((requirement) => requirement?.positionId).filter((id) =>
          typeof id === "string" && ownership.positions[id]?.teamId === schedule.teamId,
        ));
      const scopedPositionIds = activePositions
        .filter((position) => position.teamId === schedule.teamId)
        .filter((position) => !requiredPositionIds.size || requiredPositionIds.has(position.positionId))
        .filter((position) => evaluate(capability, resourceFor(createScopeResource({
          churchId,
          teamId: schedule.teamId,
          scope: { type: "position", id: position.positionId },
          position,
        }))).status === "allow")
        .map((position) => position.positionId);
      const allowed = teamAllowed || scopedPositionIds.length > 0;
      return {
        occurrenceId: occurrence?.occurrenceId,
        allowed,
        teamAllowed,
        scopedPositionIds: teamAllowed
          ? activePositions.filter((position) => position.teamId === schedule.teamId).map((position) => position.positionId)
          : scopedPositionIds,
      };
    });
    const accessRows = evaluatedOccurrences.filter((row) => row.allowed);
    const scopedPositionIdsByOccurrenceId = Object.fromEntries(accessRows
      .filter((row) => typeof row.occurrenceId === "string")
      .map((row) => [row.occurrenceId, row.scopedPositionIds]));
    return {
      allowed: accessRows.length > 0 || (scheduleOccurrences.length === 0 &&
        evaluate(capability, teamResource).status === "allow"),
      allowedOccurrenceIds: accessRows.map((row) => row.occurrenceId).filter((id) => typeof id === "string"),
      scopedPositionIdsByOccurrenceId,
      teamWide: accessRows.some((row) => row.teamAllowed),
    };
  };

  const teamCapabilitiesByTeamId = {};
  const positionCapabilitiesById = {};
  const positionTeamByPositionId = {};
  const teamIds = new Set();

  for (const team of activeTeams) {
    const teamCapabilities = capabilityMap(evaluate, {
      churchId,
      teamId: team.teamId,
      scope: { type: "team", id: team.teamId },
    });
    teamCapabilitiesByTeamId[team.teamId] = teamCapabilities;
    if (hasScheduleRead(teamCapabilities)) teamIds.add(team.teamId);
  }

  for (const schedule of Array.isArray(schedules) ? schedules : []) {
    if (!isActive(schedule) || schedule.churchId !== churchId) continue;
    const capability = schedule.published === false
      ? "teams.schedule.viewDraft"
      : "teams.schedule.viewPublished";
    if (evaluateSchedule(schedule, capability).allowed) teamIds.add(schedule.teamId);
  }

  for (const position of activePositions) {
    positionTeamByPositionId[position.positionId] = position.teamId;
    const resource = createScopeResource({
      churchId,
      teamId: position.teamId,
      scope: { type: "position", id: position.positionId },
      position,
    });
    const capabilities = capabilityMap(evaluate, resource);
    positionCapabilitiesById[position.positionId] = capabilities;
    if (hasScheduleRead(capabilities)) teamIds.add(position.teamId);
  }

  const teamCategoriesById = keyBy(activeCategories, "categoryId");
  const rosterScopes = [];
  const seenRosterScopes = new Set();
  const addRosterScope = (scope, teamId, resource, scopedPositionIds) => {
    const key = JSON.stringify([teamId, scope.type, scope.id]);
    if (seenRosterScopes.has(key)) return;
    const capabilities = capabilityMap(evaluate, resource);
    if (!capabilities["teams.roster.view"] || !hasScheduleRead(capabilities)) return;
    seenRosterScopes.add(key);
    rosterScopes.push({
      teamId,
      scope,
      positionIds: [...scopedPositionIds].sort(),
      canViewAvailability: capabilities["teams.availability.view"] === true,
    });
  };

  for (const team of activeTeams) {
    const teamResource = { churchId, teamId: team.teamId, scope: { type: "team", id: team.teamId } };
    const teamCapabilities = teamCapabilitiesByTeamId[team.teamId];
    const teamPositionIds = activePositions.filter((position) => position.teamId === team.teamId)
      .map((position) => position.positionId);
    if (teamCapabilities["teams.roster.view"] && hasScheduleRead(teamCapabilities)) {
      addRosterScope({ type: "team", id: team.teamId }, team.teamId, teamResource, teamPositionIds);
      continue;
    }

    const categories = activeCategories.filter((category) => category.teamId === team.teamId);
    for (const category of categories) {
      const scope = { type: "category", id: category.categoryId };
      const resource = createScopeResource({ churchId, teamId: team.teamId, scope });
      const categoryPositionIds = activePositions.filter((position) =>
        position.teamId === team.teamId && position.categoryId === category.categoryId,
      ).map((position) => position.positionId);
      addRosterScope(scope, team.teamId, resource, categoryPositionIds);
    }
    for (const position of activePositions.filter((row) => row.teamId === team.teamId)) {
      if (teamCategoriesById[position.categoryId]?.teamId === team.teamId) {
        const categoryScope = JSON.stringify([team.teamId, "category", position.categoryId]);
        if (seenRosterScopes.has(categoryScope)) continue;
      }
      const scope = { type: "position", id: position.positionId };
      addRosterScope(scope, team.teamId, createScopeResource({
        churchId, teamId: team.teamId, scope, position,
      }), [position.positionId]);
    }
  }

  return {
    status: "resolved",
    authority: "grant-authoritative",
    teamIds: [...teamIds].sort(),
    teamCapabilitiesByTeamId,
    positionCapabilitiesById,
    positionTeamByPositionId,
    activePositions,
    serviceTypes: Object.values(ownership.serviceTypes),
    rosterScopes: rosterScopes.sort((left, right) =>
      left.teamId.localeCompare(right.teamId) ||
      left.scope.type.localeCompare(right.scope.type) ||
      left.scope.id.localeCompare(right.scope.id),
    ),
    evaluate,
    evaluateScopeCapability,
    evaluateSchedule,
  };
};

export const canReadGrantAwareSchedule = ({ schedule, scheduleAccess } = {}) => {
  if (!isRecord(schedule) || scheduleAccess?.authority !== "grant-authoritative") return false;
  const capability = schedule.published === false
    ? "teams.schedule.viewDraft"
    : "teams.schedule.viewPublished";
  if (scheduleAccess.evaluateSchedule) return scheduleAccess.evaluateSchedule(schedule, capability).allowed;
  const capabilities = scheduleAccess.teamCapabilitiesByTeamId?.[schedule.teamId];
  const positionCapabilities = Object.entries(scheduleAccess.positionCapabilitiesById || {})
    .filter(([positionId]) => scheduleAccess.positionTeamByPositionId?.[positionId] === schedule.teamId)
    .map(([, value]) => value);
  return capabilities?.[capability] === true || positionCapabilities.some((value) => value?.[capability] === true);
};
