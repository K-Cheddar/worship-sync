import { randomUUID } from "node:crypto";

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const copyFields = (value, fields) => Object.fromEntries(fields
  .filter((field) => Object.hasOwn(value || {}, field))
  .map((field) => [field, value[field]]));

const OCCURRENCE_FIELDS = [
  "occurrenceId", "logicalOccurrenceId", "serviceId", "serviceIds", "groupId",
  "name", "startsAt", "serviceDate", "serviceTypeId", "positionRequirements",
];

const projectOccurrence = (occurrence, positionsById) => ({
  ...copyFields(occurrence, OCCURRENCE_FIELDS.filter((field) => field !== "positionRequirements")),
  ...(Array.isArray(occurrence?.positionRequirements) ? {
    positionRequirements: occurrence.positionRequirements
      .filter((requirement) => positionsById.has(requirement?.positionId))
      .map((requirement) => copyFields(requirement, ["positionId", "count", "minLevelId"])),
  } : {}),
});

const assignedIds = (cell) => [
  cell?.primaryMemberId,
  ...(Array.isArray(cell?.shadows) ? cell.shadows.map((shadow) => shadow?.memberId) : []),
].filter((id) => typeof id === "string" && id.length > 0);

const projectScopedDraftMember = ({ memberId, positionId, schedule, membersById, scopedRosterById, projectedMembers, teamMemberIds, exposeIdentity = false }) => {
  const sourceMember = membersById.get(memberId);
  if (sourceMember && sourceMember.churchId === schedule.churchId && !sourceMember.archivedAt) {
    if (!scopedRosterById.has(memberId)) {
      projectedMembers.set(memberId, {
        memberId,
        churchId: schedule.churchId,
        firstName: sourceMember.firstName || "",
        lastName: sourceMember.lastName || "",
        positionIds: [positionId],
        blockoutDates: [],
      });
    }
    teamMemberIds.add(memberId);
    return memberId;
  }
  if (exposeIdentity) {
    projectedMembers.set(memberId, {
      memberId,
      churchId: schedule.churchId,
      firstName: "Assigned",
      lastName: "",
      positionIds: [positionId],
      blockoutDates: [],
    });
    teamMemberIds.add(memberId);
    return memberId;
  }
  const safeId = `assigned:${randomUUID()}`;
  projectedMembers.set(safeId, {
    memberId: safeId,
    churchId: schedule.churchId,
    firstName: "Assigned",
    lastName: "",
    positionIds: [],
    blockoutDates: [],
  });
  teamMemberIds.add(safeId);
  return safeId;
};

const projectAssignments = ({ schedule, view, scopeByOccurrenceId, membersById, scopedRosterById, teamMemberIds }) => {
  const projected = {};
  const projectedMembers = new Map();
  const publishedMemberIds = new Map();

  for (const occurrenceId of view.allowedOccurrenceIds) {
    const occurrenceAssignments = schedule.assignments?.[occurrenceId];
    if (!isRecord(occurrenceAssignments)) continue;
    const scopedPositionIds = new Set(scopeByOccurrenceId[occurrenceId] || []);
    const cells = {};
    for (const [cellKey, cell] of Object.entries(occurrenceAssignments)) {
      if (!isRecord(cell)) continue;
      const separator = cellKey.lastIndexOf("::");
      const positionId = separator > 0 ? cellKey.slice(0, separator) : "";
      const ids = assignedIds(cell);
      if (ids.length === 0) continue;

      const cellPermissions = schedule.assignmentCapabilitiesByOccurrenceId?.[occurrenceId]?.[positionId];
      const canEditIdentity = Boolean(cellPermissions?.create || cellPermissions?.edit || cellPermissions?.remove);
      if (schedule.published !== false && !canEditIdentity) {
        const memberId = typeof cell.primaryMemberId === "string" ? cell.primaryMemberId : "";
        const projectPublishedId = (sourceId) => {
          const sourceMember = membersById.get(sourceId);
          if (!sourceMember || sourceMember.churchId !== schedule.churchId || sourceMember.archivedAt) {
            const safeId = `assigned:${randomUUID()}`;
            projectedMembers.set(safeId, {
              memberId: safeId, churchId: schedule.churchId, firstName: "Assigned", lastName: "",
              positionIds: [], blockoutDates: [],
            });
            teamMemberIds.add(safeId);
            return safeId;
          }
          let safeId = publishedMemberIds.get(sourceId);
          if (!safeId) {
            safeId = `published:${randomUUID()}`;
            publishedMemberIds.set(sourceId, safeId);
            projectedMembers.set(safeId, {
              memberId: safeId, churchId: schedule.churchId,
              firstName: sourceMember.firstName || "", lastName: sourceMember.lastName || "",
              positionIds: [], blockoutDates: [],
            });
          }
          teamMemberIds.add(safeId);
          return safeId;
        };
        const primaryMemberId = memberId ? projectPublishedId(memberId) : "";
        const shadows = (Array.isArray(cell.shadows) ? cell.shadows : [])
          .filter((shadow) => typeof shadow?.memberId === "string" && shadow.memberId)
          .map((shadow) => ({
            memberId: projectPublishedId(shadow.memberId),
            ...(shadow.kind === "shadow" || shadow.kind === "reverse_shadow" ? { kind: shadow.kind } : {}),
          }));
        cells[cellKey] = {
          ...(primaryMemberId ? { primaryMemberId } : {}),
          ...(shadows.length ? { shadows } : {}),
        };
      } else if (scopedPositionIds.has(positionId) || canEditIdentity) {
        const primaryMemberId = typeof cell.primaryMemberId === "string" ? cell.primaryMemberId : "";
        const shadows = (Array.isArray(cell.shadows) ? cell.shadows : [])
          .filter((shadow) => typeof shadow?.memberId === "string" && shadow.memberId.length > 0)
          .map((shadow) => ({
            memberId: projectScopedDraftMember({
              memberId: shadow.memberId,
              positionId,
              schedule,
              membersById,
              scopedRosterById,
              projectedMembers,
              teamMemberIds,
              exposeIdentity: canEditIdentity,
            }),
            ...(shadow.kind === "shadow" || shadow.kind === "reverse_shadow" ? { kind: shadow.kind } : {}),
          }));
        const projectedCell = {};
        if (primaryMemberId) {
          projectedCell.primaryMemberId = projectScopedDraftMember({
            memberId: primaryMemberId,
            positionId,
            schedule,
            membersById,
            scopedRosterById,
            projectedMembers,
            teamMemberIds,
            exposeIdentity: canEditIdentity,
          });
        }
        if (shadows.length) projectedCell.shadows = shadows;
        cells[cellKey] = projectedCell;
      } else {
        const safeAssignmentId = () => {
          const safeId = `assigned:${randomUUID()}`;
          projectedMembers.set(safeId, {
            memberId: safeId, churchId: schedule.churchId, firstName: "Assigned", lastName: "",
            positionIds: [], blockoutDates: [],
          });
          teamMemberIds.add(safeId);
          return safeId;
        };
        cells[cellKey] = {
          ...(typeof cell.primaryMemberId === "string" ? { primaryMemberId: safeAssignmentId() } : {}),
          ...(Array.isArray(cell.shadows) && cell.shadows.length ? {
            shadows: cell.shadows.filter((shadow) => typeof shadow?.memberId === "string" && shadow.memberId)
              .map((shadow) => ({
                memberId: safeAssignmentId(),
                ...(shadow.kind === "shadow" || shadow.kind === "reverse_shadow" ? { kind: shadow.kind } : {}),
              })),
          } : {}),
        };
      }
    }
    if (Object.keys(cells).length) projected[occurrenceId] = cells;
  }

  publishedMemberIds.forEach((_safeId, sourceId) => {
    const safeId = publishedMemberIds.get(sourceId);
    teamMemberIds.add(safeId);
  });
  return { assignments: projected, members: projectedMembers };
};

const projectScheduleRecord = ({ schedule, scheduleAccess, membersById, scopedRosterById, teamMemberIds }) => {
  const published = schedule?.published !== false;
  const view = scheduleAccess.evaluateSchedule(
    schedule,
    published ? "teams.schedule.viewPublished" : "teams.schedule.viewDraft",
  );
  if (!view.allowed) return null;
  // Published access retains team context within each authorized occurrence.
  // A grant scoped to one service type must never disclose its sibling rows.
  const visibleOccurrenceIds = view.allowedOccurrenceIds;
  const assignmentCapabilitiesByOccurrenceId = {};
  for (const occurrence of Array.isArray(schedule.occurrences) ? schedule.occurrences : []) {
    const occurrenceId = occurrence?.occurrenceId;
    if (!visibleOccurrenceIds.includes(occurrenceId)) continue;
    const serviceTypeId = typeof occurrence.serviceTypeId === "string" ? occurrence.serviceTypeId : undefined;
    const byPositionId = {};
    for (const position of scheduleAccess.activePositions || []) {
      if (position.teamId !== schedule.teamId) continue;
      const scope = { type: "position", id: position.positionId };
      const allows = (capability) => scheduleAccess.evaluateScopeCapability({
        capability, teamId: schedule.teamId, scope, serviceTypeId,
      }).status === "allow";
      const capabilities = {
        create: allows("teams.schedule.assignments.create"),
        edit: allows("teams.schedule.assignments.edit"),
        remove: allows("teams.schedule.assignments.remove"),
        shadows: allows("teams.shadows.manage"),
      };
      if (Object.values(capabilities).some(Boolean)) byPositionId[position.positionId] = capabilities;
    }
    assignmentCapabilitiesByOccurrenceId[occurrenceId] = byPositionId;
  }
  const positions = new Map((scheduleAccess.activePositions || [])
    .filter((position) => position.teamId === schedule.teamId)
    .map((position) => [position.positionId, position]));
  const occurrences = (Array.isArray(schedule.occurrences) ? schedule.occurrences : [])
    .filter((occurrence) => visibleOccurrenceIds.includes(occurrence?.occurrenceId))
    .map((occurrence) => projectOccurrence(occurrence, positions));
  const projected = {
    ...copyFields(schedule, [
      "scheduleId", "churchId", "name", "teamId", "startDate", "endDate", "source",
      "generatedPeriodKey", "published", "archivedAt",
    ]),
    serviceIds: [...new Set(occurrences.flatMap((occurrence) => occurrence.serviceIds || [occurrence.serviceId]).filter(Boolean))],
    occurrences,
    assignmentCapabilitiesByOccurrenceId,
  };
  if (!Object.hasOwn(projected, "published")) projected.published = true;

  if (schedule.assignments && isRecord(schedule.assignments)) {
    const scheduleWithCapabilities = { ...schedule, assignmentCapabilitiesByOccurrenceId };
    const assignmentProjection = projectAssignments({
      schedule: scheduleWithCapabilities,
      view: { ...view, allowedOccurrenceIds: visibleOccurrenceIds },
      scopeByOccurrenceId: view.scopedPositionIdsByOccurrenceId,
      membersById,
      scopedRosterById,
      teamMemberIds,
    });
    projected.assignments = assignmentProjection.assignments;
    projected.hasScheduleData = Object.keys(assignmentProjection.assignments).length > 0;
    return { schedule: projected, members: assignmentProjection.members };
  }

  projected.assignmentsOmitted = true;
  projected.hasScheduleData = schedule.hasScheduleData === true;
  return { schedule: projected, members: new Map() };
};

/** Project a bootstrap or one hydrated schedule for a persisted grant reader. */
export const projectGrantAwareScheduleBootstrap = ({
  data = {},
  scheduleAccess,
  rosterMembers = [],
} = {}) => {
  const visibleTeamIds = new Set(scheduleAccess.teamIds || []);
  const sourceTeams = (Array.isArray(data.teams) ? data.teams : [])
    .filter((team) => visibleTeamIds.has(team.teamId || team.id));
  const teams = sourceTeams.map((team) => ({
    ...copyFields(team, ["teamId", "churchId", "name", "color", "icon", "archivedAt"]),
    memberIds: [],
  }));
  const membersById = new Map((Array.isArray(data.members) ? data.members : [])
    .filter((member) => member?.memberId)
    .map((member) => [member.memberId, member]));
  const projectedMembers = new Map();
  const teamMemberIds = new Map(teams.map((team) => [team.teamId, new Set()]));

  for (const roster of rosterMembers) {
    if (!visibleTeamIds.has(roster.teamId)) continue;
    const teamIds = teamMemberIds.get(roster.teamId);
    for (const member of roster.members || []) {
      const current = projectedMembers.get(member.memberId) || {};
      const positionIds = new Set([...(current.positionIds || []), ...(member.positionIds || [])]);
      const qualificationsById = new Map([...(current.qualifications || []), ...(member.qualifications || [])]
        .map((qualification) => [qualification.qualificationId, qualification]));
      projectedMembers.set(member.memberId, {
        ...current,
        ...copyFields(member, [
          "memberId", "title", "firstName", "lastName", "profileImageUrl", "positionIds",
          "desiredPositionIds", "qualifications",
          "serviceAvailability",
        ]),
        churchId: data.teams?.find((team) => (team.teamId || team.id) === roster.teamId)?.churchId,
        positionIds: [...positionIds],
        qualifications: [...qualificationsById.values()].map((row) => copyFields(row, [
          "qualificationId", "areaId", "levelId", "status", "completedAt", "expiresAt",
        ])),
        blockoutDates: member.availability?.blockedOutRanges || [],
        ...(member.availability ? {
          recurringAvailability: member.availability.recurring,
        } : {}),
      ...(member.serviceAvailability ? { serviceAvailability: member.serviceAvailability } : {}),
      });
      teamIds.add(member.memberId);
    }
  }

  const schedules = [];
  for (const schedule of Array.isArray(data.schedules) ? data.schedules : []) {
    if (!visibleTeamIds.has(schedule?.teamId) || schedule?.archivedAt) continue;
    const result = projectScheduleRecord({
      schedule,
      scheduleAccess,
      membersById,
      scopedRosterById: projectedMembers,
      teamMemberIds: teamMemberIds.get(schedule.teamId),
    });
    if (!result) continue;
    schedules.push(result.schedule);
    result.members.forEach((member, id) => {
      projectedMembers.set(id, member);
    });
  }

  for (const team of teams) team.memberIds = [...teamMemberIds.get(team.teamId)];
  const positions = (Array.isArray(data.positions) ? data.positions : [])
    .filter((position) => visibleTeamIds.has(position.teamId) && !position.archivedAt &&
      !["archived", "deleted", "inactive"].includes(position.status))
    .map((position) => copyFields(position, [
      "positionId", "churchId", "teamId", "name", "icon", "order", "categoryId",
      "categoryName", "categoryOrder", "categoryStatus", "groupId", "archivedAt",
      "positionRequirements",
    ]));
  const teamCategories = (Array.isArray(data.teamCategories) ? data.teamCategories : [])
    .filter((category) => visibleTeamIds.has(category.teamId) && !category.archivedAt &&
      !["archived", "deleted", "inactive"].includes(category.status))
    .map((category) => copyFields(category, ["categoryId", "churchId", "teamId", "name", "order", "status", "archivedAt"]));
  const visiblePositionIds = new Set(positions.map((position) => position.positionId));
  const scheduleCapabilitiesByTeamId = Object.fromEntries([...visibleTeamIds].map((teamId) => {
    const teamCapabilities = scheduleAccess.teamCapabilitiesByTeamId?.[teamId] || {};
    const positionCapabilities = Object.entries(scheduleAccess.positionCapabilitiesById || {})
      .filter(([positionId]) => scheduleAccess.positionTeamByPositionId?.[positionId] === teamId)
      .map(([, capabilities]) => capabilities);
    const teamSchedules = (Array.isArray(data.schedules) ? data.schedules : [])
      .filter((schedule) => schedule?.teamId === teamId);
    return [teamId, {
      viewPublished: teamCapabilities["teams.schedule.viewPublished"] === true ||
        positionCapabilities.some((row) => row["teams.schedule.viewPublished"] === true) ||
        teamSchedules.some((schedule) => scheduleAccess.evaluateSchedule(schedule, "teams.schedule.viewPublished").allowed),
      viewDraft: teamCapabilities["teams.schedule.viewDraft"] === true ||
        positionCapabilities.some((row) => row["teams.schedule.viewDraft"] === true) ||
        teamSchedules.some((schedule) => scheduleAccess.evaluateSchedule(schedule, "teams.schedule.viewDraft").allowed),
      assign: false,
      publish: false,
      notify: false,
    }];
  }));

  return {
    members: [...projectedMembers.values()],
    positions: positions.filter((position) => visiblePositionIds.has(position.positionId)),
    teamCategories,
    teams,
    schedules,
    ...(data.scheduleHydrationWindow ? { scheduleHydrationWindow: data.scheduleHydrationWindow } : {}),
    ...(data.truncated === true ? { truncated: true } : {}),
    scheduleAccess: {
      authority: "grant-authoritative",
      teamIds: [...visibleTeamIds],
      effectiveCapabilitiesByTeamId: scheduleCapabilitiesByTeamId,
      scheduleMutationsAvailable: scheduleAccess.scheduleMutationsAvailable === true,
    },
  };
};

export const projectGrantAwareScheduleDetail = ({
  schedule,
  scheduleAccess,
  rosterMembers = [],
  team,
  positions = [],
  members = [],
} = {}) => {
  const data = { teams: team ? [team] : [], positions, schedules: [schedule], members };
  const rosterScopeRows = rosterMembers.map((row) => ({ ...row, members: row.members || [] }));
  const projected = projectGrantAwareScheduleBootstrap({ data, scheduleAccess, rosterMembers: rosterScopeRows });
  const projectedSchedule = projected.schedules[0] || null;
  return projectedSchedule ? { schedule: projectedSchedule, members: projected.members } : null;
};
