const copyDefinedFields = (source, fields) => {
  const result = {};
  for (const field of fields) {
    if (Object.hasOwn(source, field)) result[field] = source[field];
  }
  return result;
};

const READ_ONLY_MEMBER_FIELDS = [
  "memberId",
  "churchId",
  "title",
  "firstName",
  "lastName",
  "profileImageUrl",
];
// userId and invitedAt stay omitted: the current Member editor uses them for
// account-link controls, which scoped manager UI must separate from team
// management before those controls can be exposed here.
const QUALIFICATION_FIELDS = [
  "qualificationId",
  "areaId",
  "levelId",
  "status",
  "completedAt",
  "expiresAt",
  "notes",
];
const VIEW_ONLY_SCHEDULE_FIELDS = [
  "scheduleId",
  "churchId",
  "name",
  "description",
  "teamId",
  "startDate",
  "endDate",
  "serviceIds",
  "source",
  "generatedPeriodKey",
  "occurrences",
  "archivedAt",
  "assignmentsOmitted",
  "sentAt",
  "assignmentCounts",
  "hasScheduleData",
  "assignments",
  "microphoneAssignments",
  "iemAssignments",
  "additionalPositionSlots",
];

/**
 * Resolve only the caller's own active roster link. The id must agree with the
 * canonical document id and be unique within the active church roster; names
 * and contact fields never participate in identity matching.
 */
export const resolveSelfMemberId = ({
  churchId,
  userId,
  members,
  truncated = false,
} = {}) => {
  if (
    truncated ||
    typeof churchId !== "string" || !churchId ||
    typeof userId !== "string" || !userId ||
    !Array.isArray(members)
  ) {
    return null;
  }

  const activeMembers = members.filter(
    (member) => member && member.churchId === churchId && !member.archivedAt,
  );
  const linkedMembers = activeMembers.filter((member) => member.userId === userId);
  if (linkedMembers.length !== 1) return null;

  const [member] = linkedMembers;
  if (
    typeof member.memberId !== "string" || !member.memberId ||
    member.id !== member.memberId ||
    activeMembers.filter((candidate) => candidate.memberId === member.memberId).length !== 1
  ) {
    return null;
  }
  return member.memberId;
};

export const projectViewOnlySchedule = (schedule) => {
  const projected = copyDefinedFields(schedule, VIEW_ONLY_SCHEDULE_FIELDS);
  if (Array.isArray(schedule.guests)) {
    projected.guests = schedule.guests
      .filter((guest) => guest && typeof guest === "object")
      .map((guest) => copyDefinedFields(guest, ["guestId", "name"]));
  }
  return projected;
};

/**
 * Project the full church Teams bootstrap to data a resolved access object may
 * receive. access must come from resolveEffectiveTeamAccess, whose resolver
 * must receive the complete canonical active team set for this church.
 */
export const projectTeamsBootstrapForAccess = ({ data, access } = {}) => {
  const rawSource = data && typeof data === "object" ? data : {};
  const sourceTeams = Array.isArray(rawSource.teams) ? rawSource.teams : null;
  // Derive a coarse assignment status from the canonical source before applying
  // the caller's team scope. Hidden team IDs and names never enter the projection.
  const activeMembershipTeams = sourceTeams?.filter(
    (team) => team && !team.archivedAt,
  ) || [];
  const canDetermineTeamMemberships = Boolean(
    sourceTeams &&
    rawSource.truncated !== true &&
    activeMembershipTeams.every((team) =>
      typeof (team.teamId || team.id) === "string" &&
      (team.teamId || team.id).trim() !== "" &&
      Array.isArray(team.memberIds) &&
      team.memberIds.every((memberId) =>
        typeof memberId === "string" && memberId.trim() !== "",
      ),
    ),
  );
  const memberIdsWithMembership = new Set(
    activeMembershipTeams.flatMap((team) =>
      Array.isArray(team.memberIds) ? team.memberIds : [],
    ),
  );
  const getTeamMembershipStatus = (member) => {
    if (!canDetermineTeamMemberships || !member?.memberId) return "unknown";
    return memberIdsWithMembership.has(member.memberId) ? "assigned" : "none";
  };
  const source = {
    ...rawSource,
    members: (Array.isArray(rawSource.members) ? rawSource.members : []).map((member) =>
      member && typeof member === "object"
        ? { ...member, teamMembershipStatus: getTeamMembershipStatus(member) }
        : member,
    ),
  };
  // Only Teams editors receive the raw church-wide projection. View-all users
  // still need the same read projection used by scoped readers so private
  // member fields and management-only schedule data do not cross the boundary.
  if (access?.editAll === true) return source;
  const visibleTeamIds = access?.viewAll === true
    ? new Set(
        (Array.isArray(source.teams) ? source.teams : [])
          .filter((team) => team && !team.archivedAt)
          .map((team) => team.teamId || team.id)
          .filter(Boolean),
      )
    : access?.viewTeamIds instanceof Set
      ? access.viewTeamIds
      : new Set();
  const editableTeamIds =
    access?.editTeamIds instanceof Set ? access.editTeamIds : new Set();

  // Recheck active records so archived or malformed teams cannot be exposed
  // through stale scope IDs.
  const teams = (Array.isArray(source.teams) ? source.teams : []).filter(
    (team) =>
      team && !team.archivedAt && visibleTeamIds.has(team.teamId || team.id),
  );
  const projectedTeamIds = new Set(teams.map((team) => team.teamId || team.id));
  const activeSourceTeams = (
    Array.isArray(source.teams) ? source.teams : []
  ).filter((team) => team && !team.archivedAt && (team.teamId || team.id));
  const activeSourceTeamIds = new Set(
    activeSourceTeams.map((team) => team.teamId || team.id),
  );
  const sourceTeamIds = new Set(
    (Array.isArray(source.teams) ? source.teams : [])
      .map((team) => team?.teamId || team?.id)
      .filter(Boolean),
  );
  const sourceTeamById = new Map(
    (Array.isArray(source.teams) ? source.teams : [])
      .map((team) => [team?.teamId || team?.id, team])
      .filter(([teamId]) => teamId),
  );
  const allPositions = Array.isArray(source.positions) ? source.positions : [];
  const allPositionById = new Map(
    allPositions
      .filter((position) => position?.positionId)
      .map((position) => [position.positionId, position]),
  );
  const allQualificationAreas = Array.isArray(source.qualificationAreas)
    ? source.qualificationAreas
    : [];
  const allAreaById = new Map(
    allQualificationAreas
      .filter((area) => area?.areaId)
      .map((area) => [area.areaId, area]),
  );
  const positions = (
    Array.isArray(source.positions) ? source.positions : []
  ).filter((position) => position && projectedTeamIds.has(position.teamId));
  const positionById = new Map(
    positions.map((position) => [position.positionId, position]),
  );
  const teamRoles = (
    Array.isArray(source.teamRoles) ? source.teamRoles : []
  ).filter((role) => role && projectedTeamIds.has(role.teamId));
  const roleById = new Map(teamRoles.map((role) => [role.roleId, role]));
  const allRoleById = new Map(
    (Array.isArray(source.teamRoles) ? source.teamRoles : [])
      .filter((role) => role?.roleId)
      .map((role) => [role.roleId, role]),
  );
  const qualificationAreas = (
    Array.isArray(source.qualificationAreas) ? source.qualificationAreas : []
  ).filter((area) => area && projectedTeamIds.has(area.teamId));
  const areaById = new Map(
    qualificationAreas.map((area) => [area.areaId, area]),
  );
  const qualificationLevels = (
    Array.isArray(source.qualificationLevels) ? source.qualificationLevels : []
  ).filter((level) => level && areaById.has(level.areaId));
  const levelById = new Map(
    qualificationLevels.map((level) => [level.levelId, level]),
  );
  const allLevelById = new Map(
    (Array.isArray(source.qualificationLevels) ? source.qualificationLevels : [])
      .filter((level) => level?.levelId)
      .map((level) => [level.levelId, level]),
  );
  const memberIds = new Set(
    teams.flatMap((team) =>
      Array.isArray(team.memberIds) ? team.memberIds : [],
    ),
  );
  const membersById = new Map(
    (Array.isArray(source.members) ? source.members : [])
      .filter((member) => member?.memberId && !member.archivedAt)
      .map((member) => [member.memberId, member]),
  );
  const rosterMembersComplete = rawSource.rosterMembersComplete === true;

  const members = [];
  const editableMemberIds = [];
  const teamProfileReadyMemberIds = [];
  for (const memberId of memberIds) {
    const member = membersById.get(memberId);
    if (!member) continue;

    const memberTeamIds = new Set(
      activeSourceTeams
        .filter((team) => team.memberIds?.includes(memberId))
        .map((team) => team.teamId || team.id),
    );
    const relevantTeamIds = new Set(memberTeamIds);
    // Truncation means this projection cannot prove it considered every team.
    // TODO: truncated currently covers any capped Teams collection, so even
    // schedule/intake-only truncation suppresses scoped member editing. Keep
    // failing closed until per-collection completeness is available.
    let hasUnresolvedOwnership = source.truncated === true;
    let hasIncompleteTeamProfile = source.truncated === true;
    for (const field of [
      "positionIds",
      "desiredPositionIds",
      "qualifications",
    ]) {
      if (member[field] !== undefined && !Array.isArray(member[field])) {
        hasUnresolvedOwnership = true;
      }
    }
    const addKnownTeamOwnership = (teamId) => {
      if (!teamId || !sourceTeamIds.has(teamId)) {
        hasUnresolvedOwnership = true;
        return;
      }
      const ownerTeam = sourceTeamById.get(teamId);
      if (
        ownerTeam?.churchId !== undefined &&
        member.churchId !== undefined &&
        ownerTeam.churchId !== member.churchId
      ) {
        hasUnresolvedOwnership = true;
        return;
      }
      // A known archived owner is stale metadata, not current ownership.
      if (activeSourceTeamIds.has(teamId)) relevantTeamIds.add(teamId);
    };
    if (
      member.teamMemberships !== undefined &&
      (!member.teamMemberships || typeof member.teamMemberships !== "object" || Array.isArray(member.teamMemberships))
    ) {
      hasUnresolvedOwnership = true;
    }
    for (const [teamId, membership] of Object.entries(member.teamMemberships || {})) {
      if (!membership || typeof membership !== "object" || Array.isArray(membership)) {
        hasUnresolvedOwnership = true;
      }
      if (membership?.teamId && membership.teamId !== teamId) {
        hasUnresolvedOwnership = true;
      }
      addKnownTeamOwnership(teamId);
    }
    const positionIds = new Set([
      ...(Array.isArray(member.positionIds) ? member.positionIds : []),
      ...(Array.isArray(member.desiredPositionIds)
        ? member.desiredPositionIds
        : []),
    ]);
    for (const positionId of positionIds) {
      const position = allPositionById.get(positionId);
      if (!position) {
        hasUnresolvedOwnership = true;
        continue;
      }
      if (
        typeof positionId !== "string" ||
        position.positionId !== positionId ||
        position.churchId !== member.churchId
      ) {
        hasIncompleteTeamProfile = true;
      }
      if (
        position.churchId !== undefined &&
        member.churchId !== undefined &&
        position.churchId !== member.churchId
      ) {
        hasUnresolvedOwnership = true;
        continue;
      }
      addKnownTeamOwnership(position.teamId);
    }
    const qualificationIds = new Set();
    for (const qualification of Array.isArray(member.qualifications)
      ? member.qualifications
      : []) {
      if (!qualification || typeof qualification !== "object" || Array.isArray(qualification)) {
        hasUnresolvedOwnership = true;
        continue;
      }
      const qualificationId = typeof qualification.qualificationId === "string"
        ? qualification.qualificationId.trim()
        : "";
      if (
        !qualificationId ||
        qualification.qualificationId !== qualificationId ||
        qualificationIds.has(qualificationId)
      ) {
        hasIncompleteTeamProfile = true;
      }
      qualificationIds.add(qualificationId);
      if (
        typeof qualification.areaId !== "string" ||
        !qualification.areaId.trim() ||
        qualification.areaId !== qualification.areaId.trim()
      ) {
        hasIncompleteTeamProfile = true;
      }
      if (
        Object.hasOwn(qualification, "status") &&
        !["in_training", "completed", "expired"].includes(qualification.status)
      ) {
        hasIncompleteTeamProfile = true;
      }
      for (const field of ["completedAt", "expiresAt", "notes"]) {
        if (Object.hasOwn(qualification, field) && typeof qualification[field] !== "string") {
          hasIncompleteTeamProfile = true;
        }
      }
      const areaTeamId = allAreaById.get(qualification.areaId)?.teamId;
      if (qualification?.areaId && !allAreaById.has(qualification.areaId)) {
        hasUnresolvedOwnership = true;
      }
      if (
        qualification?.areaId &&
        allAreaById.has(qualification.areaId) &&
        !areaTeamId
      ) {
        hasUnresolvedOwnership = true;
      }
      if (qualification.teamId && !sourceTeamIds.has(qualification.teamId)) {
        hasUnresolvedOwnership = true;
      }
      if (qualification.teamId && areaTeamId && qualification.teamId !== areaTeamId) {
        hasUnresolvedOwnership = true;
      }
      const area = allAreaById.get(qualification.areaId);
      if (qualification.areaId && area && area.churchId !== member.churchId) {
        hasIncompleteTeamProfile = true;
      }
      if (qualification.levelId) {
        const level = allLevelById.get(qualification.levelId);
        if (
          !level ||
          level.churchId !== member.churchId ||
          level.areaId !== qualification.areaId ||
          (level.levelId !== undefined && level.levelId !== qualification.levelId)
        ) {
          hasIncompleteTeamProfile = true;
        }
      }
      addKnownTeamOwnership(areaTeamId || qualification.teamId);
    }
    for (const [teamId, membership] of Object.entries(member.teamMemberships || {})) {
      const roleId = membership?.roleId;
      if (roleId === undefined || roleId === null || roleId === "") continue;
      const role = allRoleById.get(roleId);
      if (
        typeof roleId !== "string" ||
        !role ||
        role.churchId !== member.churchId ||
        role.teamId !== teamId ||
        (role.roleId !== undefined && role.roleId !== roleId)
      ) {
        hasIncompleteTeamProfile = true;
      }
    }
    const isFullyEditable =
      relevantTeamIds.size > 0 &&
      !hasUnresolvedOwnership &&
      [...relevantTeamIds].every((teamId) => editableTeamIds.has(teamId));
    const managedMemberTeamIds = new Set(
      [...memberTeamIds].filter((teamId) => editableTeamIds.has(teamId)),
    );
    const projected = copyDefinedFields(member, READ_ONLY_MEMBER_FIELDS);
    projected.teamMembershipStatus = member.teamMembershipStatus;
    projected.positionIds = (
      Array.isArray(member.positionIds) ? member.positionIds : []
    ).filter((positionId) => positionById.has(positionId));

    if (isFullyEditable) {
      editableMemberIds.push(memberId);
      if (!hasIncompleteTeamProfile) teamProfileReadyMemberIds.push(memberId);
      projected.desiredPositionIds = (
        Array.isArray(member.desiredPositionIds)
          ? member.desiredPositionIds
          : []
      ).filter((positionId) => positionById.has(positionId));

      // Qualification notes and verification metadata are team management
      // data. Only qualifications for teams the caller edits are included.
      projected.qualifications = (
        Array.isArray(member.qualifications) ? member.qualifications : []
      ).flatMap((qualification) => {
        const area = areaById.get(qualification?.areaId);
        if (
          !area ||
          !managedMemberTeamIds.has(area.teamId) ||
          (qualification.teamId && qualification.teamId !== area.teamId)
        ) {
          return [];
        }
        const projectedQualification = copyDefinedFields(
          qualification,
          QUALIFICATION_FIELDS,
        );
        projectedQualification.teamId = area.teamId;
        if (
          projectedQualification.levelId &&
          levelById.get(projectedQualification.levelId)?.areaId !== area.areaId
        ) {
          delete projectedQualification.levelId;
        }
        return [projectedQualification];
      });

      const teamMemberships = {};
      for (const [teamId, membership] of Object.entries(
        member.teamMemberships || {},
      )) {
        // Canonical team membership and visible scope control nested entries.
        if (
          !memberTeamIds.has(teamId) ||
          (membership?.teamId && membership.teamId !== teamId)
        ) {
          continue;
        }
        const projectedMembership = { teamId };
        if (
          membership?.roleId &&
          roleById.get(membership.roleId)?.teamId === teamId
        ) {
          projectedMembership.roleId = membership.roleId;
        }
        if (membership?.roleLabel) {
          projectedMembership.roleLabel = membership.roleLabel;
        }
        // View-only memberships retain role display data at most.
        if (editableTeamIds.has(teamId)) {
          if (typeof membership?.isTeamLead === "boolean") {
            projectedMembership.isTeamLead = membership.isTeamLead;
          }
          if (Object.hasOwn(membership || {}, "notes")) {
            projectedMembership.notes = membership.notes;
          }
        }
        teamMemberships[teamId] = projectedMembership;
      }
      projected.teamMemberships = teamMemberships;
    }

    members.push(projected);
  }

  const result = {
    members,
    rosterMembersComplete,
    editableMemberIds,
    teamProfileReadyMemberIds,
    positions,
    teams,
    teamRoles,
    qualificationAreas,
    qualificationLevels,
    schedules: (Array.isArray(source.schedules) ? source.schedules : [])
      .filter((schedule) => schedule && projectedTeamIds.has(schedule.teamId))
      .map((schedule) =>
        editableTeamIds.has(schedule.teamId)
          ? schedule
          : projectViewOnlySchedule(schedule),
      ),
  };
  if (editableTeamIds.size > 0) {
    const candidateDirectoryById = new Map();
    for (const member of Array.isArray(source.members) ? source.members : []) {
      if (
        !member || typeof member !== "object" || member.archivedAt ||
        typeof member.memberId !== "string" || !member.memberId.trim() ||
        candidateDirectoryById.has(member.memberId)
      ) continue;
      candidateDirectoryById.set(member.memberId, copyDefinedFields(member, [
        "memberId",
        "title",
        "firstName",
        "lastName",
        "profileImageUrl",
      ]));
    }
    result.teamRosterCandidateDirectory = [...candidateDirectoryById.values()];
  }
  if (source.scheduleHydrationWindow) {
    result.scheduleHydrationWindow = {
      startDate: source.scheduleHydrationWindow.startDate,
      endDate: source.scheduleHydrationWindow.endDate,
    };
  }
  if (source.truncated === true) result.truncated = true;
  return result;
};
