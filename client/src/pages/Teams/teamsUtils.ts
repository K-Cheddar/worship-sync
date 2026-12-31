import {
  formatMonthly,
  formatMultiWeekly,
  formatOneTime,
  formatWeekly,
} from "../../containers/ServiceTimes/utils";
import {
  isHydratedSchedule,
  type TeamRecord,
  type TeamIntakeForm,
  type TeamIntakeRecipient,
  type TeamIntakeSubmission,
  type TeamPosition,
  type TeamQualificationArea,
  type TeamQualificationLevel,
  type TeamRole,
  type TeamRosterCandidate,
  type TeamRosterMember,
  type TeamSchedule,
  type TeamScheduleCellAssignment,
  type TeamScheduleGuest,
  type TeamScheduleShadowAssignment,
  type TeamScheduleShadowKind,
  type TeamScheduleSummary,
  type TeamService,
  type TeamBlockoutDateRange,
  type TeamsBootstrap,
} from "../../api/authTypes";
import type { TeamSchedulePayload } from "../../api/auth";
import type { MonthWeekOrdinal, ServiceTime, Weekday } from "../../types";
import generateRandomId from "../../utils/generateRandomId";
import { formatPlainDate, parsePlainDate } from "../../utils/plainDate";
import { calendarDateInTimeZone, getOccurrenceDate, oneTimeServiceInstant } from "../../utils/teamScheduleOccurrences";
import { buildShareablePublicPathUrl } from "../../utils/environment";
import { emptyData } from "./teamsConstants";
import { DEFAULT_SERVICE_TIME_COUNTDOWN_APPEARANCE } from "../../containers/ServiceTimes/serviceTimeCountdownAppearance";
import {
  DEFAULT_SERVING_FREQUENCY,
  resolveMemberMinorStatus,
} from "./memberPreferences";
import { parseSlotKey } from "./schedule/scheduleRequirements";
import type { TeamsData, TeamsDataKey } from "./types";

const normalizeRosterMember = (member: TeamRosterMember): TeamRosterMember => ({
  ...member,
  isMinor: resolveMemberMinorStatus(member),
  servingFrequency: member.servingFrequency || DEFAULT_SERVING_FREQUENCY,
  positionIds: member.positionIds || [],
  teamMemberships: member.teamMemberships || {},
  qualifications: member.qualifications || [],
  blockoutDates: member.blockoutDates || [],
});

export const normalizeSafeRosterMember = (
  member: Pick<TeamRosterMember, "memberId" | "churchId" | "title" | "firstName" | "lastName" | "profileImageUrl">,
): TeamRosterMember => normalizeRosterMember({
  ...member,
  positionIds: [],
  desiredPositionIds: [],
  teamMemberships: {},
  qualifications: [],
  blockoutDates: [],
});

const normalizeIntakeForm = (form: TeamIntakeForm): TeamIntakeForm => ({
  ...form,
  availabilityServices: form.availabilityServices || [],
  availabilityOccurrences: form.availabilityOccurrences || [],
  teamIds: form.teamIds || [],
});

const normalizeIntakeSubmission = (
  submission: TeamIntakeSubmission,
): TeamIntakeSubmission => ({
  ...submission,
  positionIds: submission.positionIds || [],
  blockoutRanges: submission.blockoutRanges || [],
  occurrenceAvailability: submission.occurrenceAvailability || {},
});

// Positions render and schedule-column order both follow `order`. Positions
// without one (legacy/just created) keep their incoming order via a stable sort.
export const sortPositionsByOrder = (
  positions: TeamPosition[],
): TeamPosition[] =>
  [...positions].sort((a, b) => {
    const orderA = Number.isFinite(a?.order)
      ? (a.order as number)
      : Number.MAX_SAFE_INTEGER;
    const orderB = Number.isFinite(b?.order)
      ? (b.order as number)
      : Number.MAX_SAFE_INTEGER;
    return orderA - orderB;
  });

export const sortTeamsByName = (teams: TeamRecord[]): TeamRecord[] =>
  [...teams].sort((a, b) => a.name.localeCompare(b.name));

export const sortTeamRolesByName = (roles: TeamRole[]): TeamRole[] =>
  [...roles].sort(
    (a, b) => a.teamId.localeCompare(b.teamId) || a.name.localeCompare(b.name),
  );

export const sortIntakeFormsByStartDate = (
  forms: TeamIntakeForm[],
): TeamIntakeForm[] =>
  [...forms].sort(
    (a, b) =>
      (b.startDate || "").localeCompare(a.startDate || "") ||
      a.name.localeCompare(b.name),
  );

export const sortTeamsDataKey = <K extends keyof TeamsData>(
  key: K,
  items: TeamsData[K],
): TeamsData[K] => {
  switch (key) {
    case "teams":
      return sortTeamsByName(items as TeamRecord[]) as TeamsData[K];
    case "teamRoles":
      return sortTeamRolesByName(items as TeamRole[]) as TeamsData[K];
    case "intakeForms":
      return sortIntakeFormsByStartDate(
        items as TeamIntakeForm[],
      ) as TeamsData[K];
    default:
      return items;
  }
};

/** Positions for multi-team pickers: teams follow the roster list, positions follow each team's Positions tab order. */
export const orderPositionsByTeamList = (
  positions: TeamPosition[],
  teams: TeamRecord[],
): TeamPosition[] => {
  const byTeam = new Map<string, TeamPosition[]>();
  positions.forEach((position) => {
    const list = byTeam.get(position.teamId) || [];
    list.push(position);
    byTeam.set(position.teamId, list);
  });
  const teamOrder = teams.map((team) => team.teamId);
  const teamIds = [
    ...teamOrder.filter((id) => byTeam.has(id)),
    ...[...byTeam.keys()].filter((id) => !teamOrder.includes(id)),
  ];
  return teamIds.flatMap((teamId) =>
    sortPositionsByOrder(byTeam.get(teamId) || []),
  );
};

export const normalizeTeamsData = (data?: Partial<TeamsData>): TeamsData => ({
  members: (data?.members || []).map(normalizeRosterMember),
  teamRosterCandidateDirectory: data?.teamRosterCandidateDirectory || [],
  rosterMembersComplete: data?.rosterMembersComplete === true,
  positions: sortPositionsByOrder(data?.positions || []),
  teams: sortTeamsByName(data?.teams || []),
  teamRoles: sortTeamRolesByName(data?.teamRoles || []),
  qualificationAreas: data?.qualificationAreas || [],
  qualificationLevels: data?.qualificationLevels || [],
  services: data?.services || [],
  schedules: data?.schedules || [],
  intakeForms: sortIntakeFormsByStartDate(
    (data?.intakeForms || []).map(normalizeIntakeForm),
  ),
  intakeSubmissions: (data?.intakeSubmissions || []).map(
    normalizeIntakeSubmission,
  ),
  intakeRecipients: data?.intakeRecipients || [],
  smsEligibilityByMemberId: data?.smsEligibilityByMemberId || {},
  smsDeliveryAttempts: data?.smsDeliveryAttempts || [],
  ...(data?.truncated === true ? { truncated: true } : {}),
});

// Normalize a single data collection without touching the rest of the dataset.
// Used when one keyed cache doc arrives over sync so we don't re-map and re-sort
// every other collection on each incoming update.
export const normalizeTeamsDataKey = <K extends TeamsDataKey>(
  key: K,
  items: TeamsData[K],
): TeamsData[K] => {
  switch (key) {
    case "members":
      return (items as TeamRosterMember[]).map(
        normalizeRosterMember,
      ) as TeamsData[K];
    case "positions":
      return sortPositionsByOrder(items as TeamPosition[]) as TeamsData[K];
    case "teams":
      return sortTeamsByName(items as TeamRecord[]) as TeamsData[K];
    case "teamRoles":
      return sortTeamRolesByName(items as TeamRole[]) as TeamsData[K];
    case "intakeForms":
      return sortIntakeFormsByStartDate(
        (items as TeamIntakeForm[]).map(normalizeIntakeForm),
      ) as TeamsData[K];
    case "intakeSubmissions":
      return (items as TeamIntakeSubmission[]).map(
        normalizeIntakeSubmission,
      ) as TeamsData[K];
    default:
      return items;
  }
};

export const buildTeamIntakePublicUrl = (token: string): string =>
  buildShareablePublicPathUrl(
    `/teams/intake/${encodeURIComponent(String(token || "").trim())}`,
  );

export const buildTeamSchedulePublicUrl = (token: string): string =>
  buildShareablePublicPathUrl(
    `/teams/schedule/${encodeURIComponent(String(token || "").trim())}`,
  );

export const formatShortOccurrenceDate = (startsAt: string, timeZone = "UTC") => {
  const date = new Date(startsAt);
  const dateStr = date.toLocaleDateString(undefined, {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  const timeStr = date.toLocaleTimeString(undefined, {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZoneName: "short",
  });
  return `${dateStr} @ ${timeStr}`;
};

export const readEntityId = <T extends Record<string, unknown>>(
  item: T,
  idField: string,
) => String(item[idField] || "");

export const upsertListItem = <T extends Record<string, unknown>>(
  list: T[],
  idField: string,
  item: T,
  replaceId?: string,
) => {
  const itemId = readEntityId(item, idField);
  const filtered = replaceId
    ? list.filter((entry) => readEntityId(entry, idField) !== replaceId)
    : list;
  const exists = filtered.some(
    (entry) => readEntityId(entry, idField) === itemId,
  );
  return exists
    ? filtered.map((entry) =>
        readEntityId(entry, idField) === itemId ? item : entry,
      )
    : [...filtered, item];
};

/**
 * Optimistic equivalents of the assignment scrubs for schedules held as
 * summaries: there are no cells to rewrite, but the cached counts must drop the
 * deleted entity so a deletion-impact warning shown straight afterwards doesn't
 * still include it.
 */
const scrubMemberFromScheduleCounts = (
  schedule: TeamScheduleSummary,
  memberId: string,
): TeamScheduleSummary => {
  if (!schedule.assignmentCounts?.byMemberId?.[memberId]) return schedule;
  const { [memberId]: _removed, ...byMemberId } =
    schedule.assignmentCounts.byMemberId;
  return {
    ...schedule,
    assignmentCounts: {
      ...schedule.assignmentCounts,
      byMemberId,
      lastAssignmentDateByMemberId: Object.fromEntries(
        Object.entries(
          schedule.assignmentCounts.lastAssignmentDateByMemberId || {},
        ).filter(([id]) => id !== memberId),
      ),
    },
  };
};

const scrubPositionsFromScheduleCounts = (
  schedule: TeamScheduleSummary,
  positionIds: Set<string>,
): TeamScheduleSummary => {
  const byPositionId = schedule.assignmentCounts?.byPositionId;
  if (!byPositionId) return schedule;
  const remaining = Object.fromEntries(
    Object.entries(byPositionId).filter(
      ([positionId]) => !positionIds.has(positionId),
    ),
  );
  if (Object.keys(remaining).length === Object.keys(byPositionId).length) {
    return schedule;
  }
  return {
    ...schedule,
    assignmentCounts: {
      byMemberId: schedule.assignmentCounts?.byMemberId || {},
      byPositionId: remaining,
    },
  };
};

const scrubMemberFromAssignments = (
  assignments: TeamSchedule["assignments"],
  memberId: string,
) =>
  Object.fromEntries(
    Object.entries(assignments || {}).map(([occurrenceId, row]) => [
      occurrenceId,
      Object.fromEntries(
        Object.entries(row || {}).flatMap(([cellKey, cell]) => {
          const normalized = normalizeAssignmentCell(cell);
          const nextCell = serializeAssignmentCell({
            primaryMemberId:
              normalized.primaryMemberId === memberId
                ? ""
                : normalized.primaryMemberId,
            shadows: normalized.shadows.filter(
              (shadow) => shadow.memberId !== memberId,
            ),
          });
          return nextCell ? [[cellKey, nextCell]] : [];
        }),
      ),
    ]),
  );

const scrubPositionsFromAssignments = (
  assignments: TeamSchedule["assignments"],
  positionIds: Set<string>,
) =>
  Object.fromEntries(
    Object.entries(assignments || {}).map(([occurrenceId, row]) => [
      occurrenceId,
      Object.fromEntries(
        Object.entries(row || {}).filter(([cellKey]) => {
          const slot = parseSlotKey(cellKey);
          return !slot || !positionIds.has(slot.positionId);
        }),
      ),
    ]),
  );

export const applyTeamEntityDeletionLocally = (
  data: TeamsData,
  key: TeamsDataKey,
  id: string,
): TeamsData => {
  if (key === "members") {
    return {
      ...data,
      members: data.members.filter((member) => member.memberId !== id),
      teams: data.teams.map((team) => ({
        ...team,
        memberIds: (team.memberIds || []).filter((memberId) => memberId !== id),
      })),
      schedules: data.schedules.map((schedule) =>
        isHydratedSchedule(schedule)
          ? {
              ...schedule,
              assignments: scrubMemberFromAssignments(schedule.assignments, id),
            }
          : scrubMemberFromScheduleCounts(schedule, id),
      ),
    };
  }

  if (key === "positions") {
    const positionIds = new Set([id]);
    return {
      ...data,
      positions: data.positions.filter(
        (position) => !positionIds.has(position.positionId),
      ),
      members: data.members.map((member) => ({
        ...member,
        positionIds: (member.positionIds || []).filter(
          (positionId) => !positionIds.has(positionId),
        ),
      })),
      schedules: data.schedules.map((schedule) =>
        isHydratedSchedule(schedule)
          ? {
              ...schedule,
              assignments: scrubPositionsFromAssignments(
                schedule.assignments,
                positionIds,
              ),
            }
          : scrubPositionsFromScheduleCounts(schedule, positionIds),
      ),
    };
  }

  if (key === "teams") {
    const ownedPositionIds = new Set(
      data.positions
        .filter((position) => position.teamId === id)
        .map((position) => position.positionId),
    );
    const ownedAreaIds = new Set(
      data.qualificationAreas
        .filter((area) => area.teamId === id)
        .map((area) => area.areaId),
    );
    const ownedRoleIds = new Set(
      data.teamRoles
        .filter((role) => role.teamId === id)
        .map((role) => role.roleId),
    );
    return {
      ...data,
      teams: data.teams.filter((team) => team.teamId !== id),
      positions: data.positions.filter(
        (position) => !ownedPositionIds.has(position.positionId),
      ),
      teamRoles: data.teamRoles.filter((role) => role.teamId !== id),
      qualificationAreas: data.qualificationAreas.filter(
        (area) => area.teamId !== id,
      ),
      qualificationLevels: data.qualificationLevels.filter(
        (level) => !ownedAreaIds.has(level.areaId),
      ),
      members: data.members.map((member) => ({
        ...member,
        positionIds: (member.positionIds || []).filter(
          (positionId) => !ownedPositionIds.has(positionId),
        ),
        teamMemberships: Object.fromEntries(
          Object.entries(member.teamMemberships || {})
            .filter(([teamId]) => teamId !== id)
            .map(([teamId, membership]) => {
              if (!membership?.roleId || !ownedRoleIds.has(membership.roleId)) {
                return [teamId, membership];
              }
              const { roleId, ...rest } = membership;
              return [teamId, rest];
            }),
        ),
        qualifications: (member.qualifications || []).filter(
          (qualification) =>
            qualification.teamId !== id &&
            !ownedAreaIds.has(qualification.areaId),
        ),
      })),
      schedules: data.schedules.map((schedule) =>
        isHydratedSchedule(schedule)
          ? {
              ...schedule,
              assignments: scrubPositionsFromAssignments(
                schedule.assignments,
                ownedPositionIds,
              ),
            }
          : scrubPositionsFromScheduleCounts(schedule, ownedPositionIds),
      ),
    };
  }

  return {
    ...data,
    [key]: (data[key] as Record<string, unknown>[]).filter((entry) => {
      const idFieldByKey: Partial<Record<TeamsDataKey, string>> = {
        teamRosterCandidateDirectory: "memberId",
        teamRoles: "roleId",
        qualificationAreas: "areaId",
        qualificationLevels: "levelId",
        schedules: "scheduleId",
        intakeForms: "formId",
        intakeSubmissions: "submissionId",
        intakeRecipients: "recipientId",
      };
      const idField = idFieldByKey[key];
      return idField ? String(entry[idField] || "") !== id : true;
    }),
  };
};

export const buildTeamsDataFromBootstrap = (response: {
  members?: TeamRosterMember[];
  teamRosterCandidateDirectory?: TeamRosterCandidate[];
  rosterMembersComplete?: boolean;
  positions?: TeamPosition[];
  teams?: TeamRecord[];
  teamRoles?: TeamRole[];
  qualificationAreas?: TeamQualificationArea[];
  qualificationLevels?: TeamQualificationLevel[];
  schedules?: (TeamSchedule | TeamScheduleSummary)[];
  intakeForms?: TeamIntakeForm[];
  intakeSubmissions?: TeamIntakeSubmission[];
  intakeRecipients?: TeamIntakeRecipient[];
  smsEligibilityByMemberId?: TeamsBootstrap["smsEligibilityByMemberId"];
  smsDeliveryAttempts?: TeamsBootstrap["smsDeliveryAttempts"];
  truncated?: boolean;
}) =>
  normalizeTeamsData({
    members: response.members,
    teamRosterCandidateDirectory: response.teamRosterCandidateDirectory,
    rosterMembersComplete: response.rosterMembersComplete,
    positions: response.positions,
    teams: response.teams,
    teamRoles: response.teamRoles,
    qualificationAreas: response.qualificationAreas,
    qualificationLevels: response.qualificationLevels,
    services: [],
    schedules: response.schedules,
    intakeForms: response.intakeForms,
    intakeSubmissions: response.intakeSubmissions,
    intakeRecipients: response.intakeRecipients,
    smsEligibilityByMemberId: response.smsEligibilityByMemberId,
    smsDeliveryAttempts: response.smsDeliveryAttempts,
    truncated: response.truncated,
  });

export const assignmentFailureKey = (serviceId: string, positionId: string) =>
  `${serviceId}|${positionId}`;

export const normalizeAssignmentCell = (
  cell?: TeamScheduleCellAssignment | string | null,
) => {
  if (typeof cell === "string") {
    return {
      primaryMemberId: cell.trim(),
      shadows: [] as TeamScheduleShadowAssignment[],
    };
  }
  return {
    primaryMemberId: String(cell?.primaryMemberId || "").trim(),
    shadows: (Array.isArray(cell?.shadows) ? cell.shadows : [])
      .map(
        (shadow): TeamScheduleShadowAssignment => ({
          memberId: String(shadow.memberId || "").trim(),
          kind: shadow.kind === "reverse_shadow" ? "reverse_shadow" : "shadow",
        }),
      )
      .filter((shadow) => shadow.memberId),
  };
};

export const serializeAssignmentCell = ({
  primaryMemberId,
  shadows,
}: {
  primaryMemberId?: string;
  shadows?: TeamScheduleShadowAssignment[];
}): TeamScheduleCellAssignment | "" => {
  const normalizedPrimary = String(primaryMemberId || "").trim();
  const normalizedShadows = (shadows || [])
    .map(
      (shadow): TeamScheduleShadowAssignment => ({
        memberId: String(shadow.memberId || "").trim(),
        kind: shadow.kind === "reverse_shadow" ? "reverse_shadow" : "shadow",
      }),
    )
    .filter((shadow) => shadow.memberId);
  if (normalizedShadows.length > 0) {
    return {
      ...(normalizedPrimary ? { primaryMemberId: normalizedPrimary } : {}),
      shadows: normalizedShadows,
    };
  }
  return normalizedPrimary ? { primaryMemberId: normalizedPrimary } : "";
};

export const getCellPrimaryMemberId = (
  cell?: TeamScheduleCellAssignment | null,
) => normalizeAssignmentCell(cell).primaryMemberId;

export const getCellShadowAssignments = (
  cell?: TeamScheduleCellAssignment | null,
) => normalizeAssignmentCell(cell).shadows;

export const getCellMemberIds = (cell?: TeamScheduleCellAssignment | null) => {
  const normalized = normalizeAssignmentCell(cell);
  return [
    normalized.primaryMemberId,
    ...normalized.shadows.map((shadow) => shadow.memberId),
  ].filter(Boolean);
};

export const shadowKindLabel = (kind: TeamScheduleShadowKind) =>
  kind === "reverse_shadow" ? "Reverse shadow" : "Shadow";

export const scheduleDraftsMatch = (
  first?: TeamSchedulePayload,
  second?: TeamSchedulePayload,
) => JSON.stringify(first || null) === JSON.stringify(second || null);

export const emptyRange = (): TeamBlockoutDateRange => ({
  startDate: "",
  endDate: "",
  notes: "",
});

export const memberName = (
  member?: (Pick<TeamRosterMember, "firstName" | "lastName"> &
    Partial<Pick<TeamRosterMember, "title">>) | null,
) => {
  if (!member) return "Unassigned";
  return `${member.title || ""} ${member.firstName} ${member.lastName}`.trim();
};

export {
  TEAMS_MEMBER_EDIT_SEARCH_PARAM,
  TEAMS_POSITION_EDIT_SEARCH_PARAM,
  TEAMS_TEAM_SEARCH_PARAM,
  buildTeamsMemberEditPath,
  buildTeamsPositionEditPath,
  buildTeamsPositionsPath,
} from "./teamsReturnNavigation";

/** @deprecated Use TEAMS_TEAM_SEARCH_PARAM from teamsReturnNavigation */
export const TEAMS_POSITIONS_TEAM_SEARCH_PARAM = "teamId";

export const getMemberTeamIds = (
  member: TeamRosterMember,
  positionTeamById: Map<string, string>,
) =>
  Array.from(
    new Set([
      ...Object.keys(member.teamMemberships || {}),
      ...(member.qualifications || [])
        .map((qualification) => qualification.teamId || "")
        .filter(Boolean),
      ...(member.positionIds || [])
        .map((positionId) => positionTeamById.get(positionId) || "")
        .filter(Boolean),
    ]),
  );

export const canEditRosterMember = ({
  member,
  positionTeamById,
  canEditTeams,
  editableTeamIds,
}: {
  member: TeamRosterMember;
  positionTeamById: Map<string, string>;
  canEditTeams: boolean;
  editableTeamIds: Set<string>;
}) => {
  if (canEditTeams) return true;
  if (editableTeamIds.size === 0) return false;
  const teamIds = getMemberTeamIds(member, positionTeamById);
  return (
    teamIds.length > 0 && teamIds.every((teamId) => editableTeamIds.has(teamId))
  );
};

export const compareTeamRosterMembersByName = (
  a: Pick<TeamRosterMember, "firstName" | "lastName">,
  b: Pick<TeamRosterMember, "firstName" | "lastName">,
) =>
  `${a.firstName} ${a.lastName}`
    .trim()
    .localeCompare(`${b.firstName} ${b.lastName}`.trim(), undefined, {
      sensitivity: "base",
    });

export const getDuplicateScheduleFirstNames = (members: TeamRosterMember[]) => {
  const counts = new Map<string, number>();
  members.forEach((member) => {
    const firstName = member.firstName.trim().toLowerCase();
    if (!firstName) return;
    counts.set(firstName, (counts.get(firstName) || 0) + 1);
  });
  return new Set(
    [...counts.entries()]
      .filter(([, count]) => count > 1)
      .map(([firstName]) => firstName),
  );
};

export const scheduleMemberName = (
  member: TeamRosterMember | null | undefined,
  duplicateFirstNames: Set<string>,
) => {
  if (!member) return "Unassigned";
  const firstName = member.firstName.trim();
  const lastInitial = member.lastName.trim().charAt(0);
  if (duplicateFirstNames.has(firstName.toLowerCase()) && lastInitial) {
    return `${firstName} ${lastInitial}.`;
  }
  return firstName || memberName(member);
};

/**
 * Guest ids share assignment cells with roster member ids, so display-only
 * surfaces can reuse the established name/export rendering without treating a
 * guest as eligible for roster pickers, availability, or notifications.
 */
export const scheduleGuestToDisplayMember = (
  guest: TeamScheduleGuest,
  churchId = "",
): TeamRosterMember => ({
  memberId: guest.guestId,
  churchId,
  firstName: guest.name,
  lastName: "",
  positionIds: [],
  blockoutDates: [],
  scheduleGuest: true,
});

export const compareTeamRosterMembersByScheduleDisplay = (
  a: TeamRosterMember,
  b: TeamRosterMember,
  duplicateFirstNames: Set<string>,
) =>
  scheduleMemberName(a, duplicateFirstNames).localeCompare(
    scheduleMemberName(b, duplicateFirstNames),
    undefined,
    { sensitivity: "base" },
  );

export const sortTeamRosterMembersAlphabetically = <T extends Pick<TeamRosterMember, "firstName" | "lastName">>(
  members: T[],
) => [...members].sort(compareTeamRosterMembersByName);

export const sortTeamRosterMembersByScheduleDisplay = (
  members: TeamRosterMember[],
  duplicateFirstNames: Set<string>,
) =>
  [...members].sort((a, b) =>
    compareTeamRosterMembersByScheduleDisplay(a, b, duplicateFirstNames),
  );

export const getScheduleMemberPositionNames = (
  member: TeamRosterMember,
  schedulePositions: TeamPosition[],
) =>
  (member.positionIds || [])
    .map(
      (positionId) =>
        schedulePositions.find((position) => position.positionId === positionId)
          ?.name,
    )
    .filter(Boolean) as string[];

const formatBlockoutDisplayDate = (value: string) => {
  const parsed = parsePlainDate(value);
  return parsed
    ? parsed.toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : value;
};

export const formatPlainDateLabel = (value: string) => {
  const parsed = parsePlainDate(value);
  return parsed
    ? parsed.toLocaleDateString(undefined, {
        month: "long",
        day: "2-digit",
        year: "numeric",
      })
    : value;
};

export const formatPlainDateRangeLabel = (
  startDate: string,
  endDate: string,
) => {
  const start = formatPlainDateLabel(startDate);
  const end = formatPlainDateLabel(endDate);
  if (startDate && startDate === endDate) return start;
  if (start && end) return `${start} – ${end}`;
  return start || end;
};

export const formatBlockoutDateRangeLabel = (range: TeamBlockoutDateRange) => {
  const endDate = range.endDate || range.startDate;
  if (!range.startDate) return "";
  if (range.startDate === endDate) {
    return formatBlockoutDisplayDate(range.startDate);
  }
  return `${formatBlockoutDisplayDate(range.startDate)} – ${formatBlockoutDisplayDate(endDate)}`;
};

/**
 * The blockout range covering `date`, or null. Plain "YYYY-MM-DD" strings, so
 * string comparison is a valid date comparison.
 *
 * Shared by the three surfaces that must agree on what "blocked out" means: the
 * assignment picker, the grid's conflict flag on an already-assigned member,
 * and the volunteer's own schedule page. An older `endDate`-less entry is read
 * as a single day.
 */
export const findBlockoutRangeForDate = (
  blockoutDates: TeamBlockoutDateRange[] | undefined,
  date: string,
): TeamBlockoutDateRange | null => {
  if (!date) return null;
  return (
    (blockoutDates || []).find((range) => {
      const start = range.startDate;
      if (!start) return false;
      return start <= date && date <= (range.endDate || start);
    }) || null
  );
};

export const serviceDateBlockedOut = (
  member: Pick<TeamRosterMember, "blockoutDates">,
  serviceDate: string,
) => findBlockoutRangeForDate(member.blockoutDates, serviceDate) !== null;

const plainDateRangesOverlap = (
  rangeAStart: string,
  rangeAEnd: string,
  rangeBStart: string,
  rangeBEnd: string,
) => rangeAStart <= rangeBEnd && rangeAEnd >= rangeBStart;

const clipBlockoutDateRangeToSchedule = (
  range: TeamBlockoutDateRange,
  scheduleStartDate: string,
  scheduleEndDate: string,
): TeamBlockoutDateRange | null => {
  const blockoutEnd = range.endDate || range.startDate;
  if (!range.startDate) return null;
  if (
    !plainDateRangesOverlap(
      range.startDate,
      blockoutEnd,
      scheduleStartDate,
      scheduleEndDate,
    )
  ) {
    return null;
  }
  const clippedStart =
    range.startDate < scheduleStartDate ? scheduleStartDate : range.startDate;
  const clippedEnd =
    blockoutEnd > scheduleEndDate ? scheduleEndDate : blockoutEnd;
  return {
    ...range,
    startDate: clippedStart,
    endDate: clippedEnd,
  };
};

/** Limits member blockouts to the portion that overlaps the active schedule window. */
export const filterBlockoutDatesForScheduleRange = (
  blockoutDates: TeamBlockoutDateRange[] | undefined,
  scheduleStartDate?: string,
  scheduleEndDate?: string,
): TeamBlockoutDateRange[] => {
  const ranges = blockoutDates || [];
  const scheduleStart = scheduleStartDate || scheduleEndDate || "";
  const scheduleEnd = scheduleEndDate || scheduleStartDate || "";
  if (!scheduleStart || !scheduleEnd) return ranges;
  return ranges
    .map((range) =>
      clipBlockoutDateRangeToSchedule(range, scheduleStart, scheduleEnd),
    )
    .filter((range): range is TeamBlockoutDateRange => range !== null);
};

export const countScheduleAssignmentsForMember = (
  assignments: TeamSchedule["assignments"] | undefined,
  memberId: string,
) => {
  if (!assignments) return 0;
  return Object.values(assignments).reduce((total, row) => {
    if (!row) return total;
    return (
      total +
      Object.values(row).filter((cell) =>
        getCellMemberIds(cell).includes(memberId),
      ).length
    );
  }, 0);
};

export type MemberServingHistory = {
  recentAssignmentCount: number;
  lastServedDate?: string;
};

const dateOneMonthBefore = (value: string) => {
  const date = parsePlainDate(value);
  if (!date) return value;
  const targetMonth = date.getMonth() - 1;
  const lastDayOfTargetMonth = new Date(
    date.getFullYear(),
    targetMonth + 1,
    0,
  ).getDate();
  return formatPlainDate(
    new Date(
      date.getFullYear(),
      targetMonth,
      Math.min(date.getDate(), lastDayOfTargetMonth),
    ),
  );
};

const scheduleOccurrenceDate = (
  schedule: TeamSchedule | TeamScheduleSummary,
  occurrenceId: string,
  timeZone: string,
) => {
  const occurrence = schedule.occurrences?.find(
    (item) => item.occurrenceId === occurrenceId,
  );
  if (occurrence?.startsAt) return getOccurrenceDate(occurrence, timeZone);
  if (occurrence?.serviceDate) return occurrence.serviceDate;
  const embeddedDate = occurrenceId.match(/(?:^|@)(\d{4}-\d{2}-\d{2})/);
  return embeddedDate?.[1];
};

/**
 * Returns completed assignment history for requested members on one team's
 * recorded schedules. Each schedule and assignment cell is visited once, so
 * rendering a roster does not repeat the history scan for every member.
 * Summaries provide exact counts for schedules that are fully in the past and
 * carry the latest assigned occurrence date for last-served UI.
 */
export const getMemberServingHistories = (
  teamId: string,
  memberIds: string[],
  schedules: (TeamSchedule | TeamScheduleSummary)[],
  throughDate = formatPlainDate(new Date()),
  timeZone = "UTC",
): Map<string, MemberServingHistory> => {
  const histories = new Map<string, MemberServingHistory>(
    memberIds.map((memberId) => [memberId, { recentAssignmentCount: 0 }]),
  );
  const recentStartDate = dateOneMonthBefore(throughDate);

  const recordServedDate = (memberId: string, servedDate: string) => {
    const history = histories.get(memberId);
    if (!history) return;
    if (!history.lastServedDate || servedDate > history.lastServedDate) {
      history.lastServedDate = servedDate;
    }
  };

  schedules
    .filter((schedule) => schedule.teamId === teamId)
    .forEach((schedule) => {
      if (!isHydratedSchedule(schedule)) {
        const scheduleStart = schedule.startDate || schedule.endDate;
        const scheduleEnd = schedule.endDate || schedule.startDate;
        if (
          schedule.assignmentCounts &&
          (!scheduleStart || scheduleStart >= recentStartDate) &&
          (!scheduleEnd || scheduleEnd <= throughDate)
        ) {
          Object.entries(schedule.assignmentCounts.byMemberId).forEach(
            ([memberId, count]) => {
              const history = histories.get(memberId);
              if (history) history.recentAssignmentCount += count;
            },
          );
        }
        Object.entries(
          schedule.assignmentCounts?.lastAssignmentDateByMemberId || {},
        ).forEach(([memberId, summaryDate]) => {
          if (summaryDate <= throughDate)
            recordServedDate(memberId, summaryDate);
        });
        return;
      }

      Object.entries(schedule.assignments || {}).forEach(
        ([occurrenceId, row]) => {
          const occurrenceDate = scheduleOccurrenceDate(schedule, occurrenceId, timeZone);
          if (!occurrenceDate || occurrenceDate > throughDate) return;
          Object.values(row || {}).forEach((cell) => {
            getCellMemberIds(cell).forEach((memberId) => {
              const history = histories.get(memberId);
              if (!history) return;
              recordServedDate(memberId, occurrenceDate);
              if (occurrenceDate >= recentStartDate) {
                history.recentAssignmentCount += 1;
              }
            });
          });
        },
      );
    });

  return histories;
};

export const scheduleMemberAssignmentCountLabel = (count: number) =>
  `Assigned ${count} ${count === 1 ? "time" : "times"} on this schedule`;

export type ScheduleMembersSortField = "name" | "assignmentCount";
export type ScheduleMembersSortDirection = "asc" | "desc";

export type ScheduleMembersSort = {
  field: ScheduleMembersSortField;
  direction: ScheduleMembersSortDirection;
};

export const defaultScheduleMembersSort = (): ScheduleMembersSort => ({
  field: "name",
  direction: "asc",
});

export const isDefaultScheduleMembersSort = (sort: ScheduleMembersSort) =>
  sort.field === "name" && sort.direction === "asc";

export const formatScheduleMembersSortLabel = (sort: ScheduleMembersSort) => {
  if (sort.field === "name") {
    return sort.direction === "asc" ? "Name, A to Z" : "Name, Z to A";
  }
  return sort.direction === "desc"
    ? "Times on schedule, most first"
    : "Times on schedule, least first";
};

export const sortScheduleMembersForPanel = (
  members: TeamRosterMember[],
  sort: ScheduleMembersSort,
  duplicateFirstNames: Set<string>,
  assignmentCounts: Map<string, number>,
) => {
  const sorted = [...members];

  if (sort.field === "name") {
    return sorted.sort((a, b) => {
      const nameDelta = compareTeamRosterMembersByScheduleDisplay(
        a,
        b,
        duplicateFirstNames,
      );
      return sort.direction === "asc" ? nameDelta : -nameDelta;
    });
  }

  const countDirection = sort.direction === "asc" ? 1 : -1;
  return sorted.sort((a, b) => {
    const countDelta =
      (assignmentCounts.get(a.memberId) || 0) -
      (assignmentCounts.get(b.memberId) || 0);
    if (countDelta !== 0) return countDelta * countDirection;
    return compareTeamRosterMembersByScheduleDisplay(a, b, duplicateFirstNames);
  });
};

export const entityMatchesQuery = (
  values: Array<string | undefined | null>,
  query: string,
) => {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) return true;
  return values
    .filter(Boolean)
    .map((value) => String(value).toLowerCase())
    .some((value) => value.includes(normalizedQuery));
};

export const memberMatchesScheduleQuery = (
  member: TeamRosterMember,
  query: string,
  duplicateFirstNames: Set<string>,
) =>
  entityMatchesQuery(
    [
      memberName(member),
      scheduleMemberName(member, duplicateFirstNames),
      member.firstName,
      member.lastName,
    ],
    query,
  );

export const memberMatchesListQuery = (
  member: TeamRosterMember,
  query: string,
  positionNames: string[] = [],
  teamNames: string[] = [],
) =>
  entityMatchesQuery(
    [
      memberName(member),
      member.firstName,
      member.lastName,
      member.notes,
      ...positionNames,
      ...teamNames,
    ],
    query,
  );

export const positionMatchesListQuery = (
  position: TeamPosition,
  query: string,
) => entityMatchesQuery([position.name, position.description], query);

export const roleMatchesListQuery = (role: TeamRole, query: string) =>
  entityMatchesQuery([role.name, role.description], query);

export const qualificationAreaMatchesListQuery = (
  area: TeamQualificationArea,
  query: string,
) => entityMatchesQuery([area.name, area.description], query);

export const entityStatus = (archivedAt?: string | null) =>
  archivedAt ? "Archived" : "Active";

export const isActive = (item: { archivedAt?: string | null }) =>
  !item.archivedAt;

/** Choose a safe initial team for creating a team-owned record. */
export const resolveTeamCreationSelection = (
  scopedTeamId: string,
  filteredTeamIds: string[],
  editableTeamIds: string[],
) => {
  if (scopedTeamId && editableTeamIds.includes(scopedTeamId)) return scopedTeamId;
  if (filteredTeamIds.length === 1 && editableTeamIds.includes(filteredTeamIds[0])) {
    return filteredTeamIds[0];
  }
  return editableTeamIds.length === 1 ? editableTeamIds[0] : "";
};

/** True when today is after the service's inclusive end date. */
export const isServicePastEnd = (
  service: { endDateISO?: string },
  now: Date = new Date(),
) => {
  if (!service.endDateISO) return false;
  const end = parsePlainDate(service.endDateISO);
  if (!end) return false;
  end.setHours(23, 59, 59, 999);
  const current = now instanceof Date ? now : new Date();
  return current.getTime() > end.getTime();
};

/**
 * Legacy current-date status helper. Date-bounded service selection must use
 * `filterServicesWithOccurrencesInRange` so planned historical or future
 * ranges remain available.
 */
export const isServiceActive = (
  service: { archivedAt?: string | null; endDateISO?: string },
  now: Date = new Date(),
) => isActive(service) && !isServicePastEnd(service, now);

export const formatServiceTiming = (
  service?: TeamService | ServiceTime | null,
  timeZone = "UTC",
) => {
  if (!service) return "";
  if (service.reccurence === "one_time")
    return formatOneTime(service.dateTimeISO, timeZone);
  if (service.reccurence === "weekly")
    return formatWeekly(
      service.dayOfWeek,
      service.time,
      service.startDateISO,
      service.endDateISO,
    );
  if (service.reccurence === "multi_weekly") {
    return formatMultiWeekly(
      service.daysOfWeek,
      service.startDateISO,
      service.endDateISO,
    );
  }
  if (service.reccurence === "monthly") {
    return formatMonthly(
      service.ordinal,
      service.weekday,
      service.time,
      service.startDateISO,
      service.endDateISO,
    );
  }
  return "";
};

export type IntakeAvailabilityServiceOption = {
  id: string;
  label: string;
  sublabel?: string;
  serviceIds: string[];
};

export const buildIntakeAvailabilityServiceOptions = (
  services: TeamService[],
  timeZone = "UTC",
): IntakeAvailabilityServiceOption[] => {
  const seenGroupIds = new Set<string>();

  return services.flatMap((service) => {
    const groupId = service.serviceGroupId;
    if (!groupId) {
      return [
        {
          id: service.serviceId,
          label: service.name,
          sublabel: formatServiceTiming(service, timeZone),
          serviceIds: [service.serviceId],
        },
      ];
    }

    if (seenGroupIds.has(groupId)) return [];
    seenGroupIds.add(groupId);

    const groupServices = services.filter(
      (item) => item.serviceGroupId === groupId,
    );
    if (groupServices.length < 2) {
      return [
        {
          id: service.serviceId,
          label: service.name,
          sublabel: formatServiceTiming(service, timeZone),
          serviceIds: [service.serviceId],
        },
      ];
    }

    const timingLabels = [
      ...new Set(
        groupServices
          .map((item) => formatServiceTiming(item, timeZone))
          .filter((label): label is string => Boolean(label)),
      ),
    ];

    return [
      {
        id: `group:${groupId}`,
        label: groupServices.map((item) => item.name).join(" & "),
        sublabel: timingLabels.join(" + "),
        serviceIds: groupServices.map((item) => item.serviceId),
      },
    ];
  });
};

/** The fields that decide which calendar day(s) a service can land on. */
export type ServiceDayShape = Pick<
  ServiceTime,
  "reccurence" | "dayOfWeek" | "daysOfWeek" | "weekday" | "dateTimeISO"
>;

/** Weekdays (0=Sun) a service can occur on, derived from its recurrence. */
export const getServiceWeekdays = (
  service: Partial<ServiceDayShape>,
  timeZone = "UTC",
): number[] => {
  switch (service.reccurence) {
    case "weekly":
      return service.dayOfWeek == null ? [] : [service.dayOfWeek];
    case "multi_weekly":
      return (service.daysOfWeek || []).map((entry) => entry.day);
    case "monthly":
      return service.weekday == null ? [] : [service.weekday];
    case "one_time": {
      const instant = oneTimeServiceInstant(service.dateTimeISO, timeZone);
      return instant ? [parsePlainDate(calendarDateInTimeZone(instant, timeZone))?.getDay() ?? -1] : [];
    }
    default:
      return [];
  }
};

/**
 * Whether two services could ever fall on the same calendar day — the
 * prerequisite for combining them into one schedule occurrence. Two one-time
 * services must share the exact date; otherwise a shared weekday is enough (a
 * weekly Sunday service and a monthly 1st-Sunday service can coincide).
 */
export const canServicesShareDay = (
  a: Partial<ServiceDayShape>,
  b: Partial<ServiceDayShape>,
  timeZone = "UTC",
): boolean => {
  const aInstant = a.reccurence === "one_time" ? oneTimeServiceInstant(a.dateTimeISO, timeZone) : null;
  const bInstant = b.reccurence === "one_time" ? oneTimeServiceInstant(b.dateTimeISO, timeZone) : null;
  const aDate =
    aInstant
      ? calendarDateInTimeZone(aInstant, timeZone)
      : undefined;
  const bDate =
    bInstant
      ? calendarDateInTimeZone(bInstant, timeZone)
      : undefined;
  if (aDate && bDate) return aDate === bDate;
  const aWeekdays = new Set(getServiceWeekdays(a, timeZone));
  return getServiceWeekdays(b, timeZone).some((weekday) => aWeekdays.has(weekday));
};

export const toTeamService = (service: ServiceTime): TeamService => ({
  ...service,
  serviceId: service.id,
  churchId: "",
});

/**
 * Work out the serviceGroupId writes needed so `serviceId` ends up combined with
 * exactly `partnerIds`. Combined services share one set of schedule assignments.
 *
 * Returns the shared `groupId` to stamp on the edited service plus `partnerUpdates`
 * for the *other* services to persist. This resolves the whole resulting state, so
 * it also handles partners pulled out of a different group: any group left with a
 * single member afterwards is dissolved (a one-service group is meaningless and
 * would merge incorrectly). A stable existing id is reused where possible so
 * re-saving doesn't churn the occurrence ids that assignments hang off of.
 */
export const planServiceGroupUpdates = ({
  services,
  serviceId,
  currentGroupId,
  partnerIds,
}: {
  services: TeamService[];
  serviceId?: string;
  currentGroupId?: string;
  partnerIds: string[];
}): {
  groupId?: string;
  partnerUpdates: { id: string; serviceGroupId?: string }[];
} => {
  const partnerSet = new Set(partnerIds.filter((id) => id && id !== serviceId));

  // Pick the shared id: reuse the edited service's current group, else a selected
  // partner's existing group, else a fresh id.
  const groupId =
    partnerSet.size === 0
      ? undefined
      : currentGroupId ||
        [...partnerSet]
          .map(
            (id) =>
              services.find((service) => service.serviceId === id)
                ?.serviceGroupId,
          )
          .find(Boolean) ||
        generateRandomId();

  // Resolve every service's resulting group: start from the current state, move the
  // edited service + its partners into `groupId`, and drop former members the
  // operator unchecked.
  const finalGroup = new Map<string, string | undefined>();
  services.forEach((service) =>
    finalGroup.set(service.serviceId, service.serviceGroupId),
  );
  if (serviceId) finalGroup.set(serviceId, groupId);
  partnerSet.forEach((id) => finalGroup.set(id, groupId));
  if (currentGroupId) {
    services.forEach((service) => {
      if (
        service.serviceId !== serviceId &&
        service.serviceGroupId === currentGroupId &&
        !partnerSet.has(service.serviceId)
      ) {
        finalGroup.set(service.serviceId, undefined);
      }
    });
  }

  // Count members per resulting group (including the edited service, which may be a
  // not-yet-persisted new service), then dissolve any group down to one member.
  const counts = new Map<string, number>();
  const bump = (id?: string) => {
    if (id) counts.set(id, (counts.get(id) || 0) + 1);
  };
  finalGroup.forEach((id) => bump(id));
  if (!serviceId) bump(groupId);
  finalGroup.forEach((id, key) => {
    if (id && counts.get(id) === 1) finalGroup.set(key, undefined);
  });
  const resultGroupId =
    groupId && counts.get(groupId) === 1 ? undefined : groupId;

  const partnerUpdates: { id: string; serviceGroupId?: string }[] = [];
  services.forEach((service) => {
    if (service.serviceId === serviceId) return;
    const next = finalGroup.get(service.serviceId);
    if (next !== service.serviceGroupId) {
      partnerUpdates.push({ id: service.serviceId, serviceGroupId: next });
    }
  });

  return { groupId: resultGroupId, partnerUpdates };
};

/**
 * When a service is deleted, dissolve its combined group if fewer than two members
 * would remain — a one-service group is meaningless and would otherwise leave a
 * dangling serviceGroupId. Returns the serviceGroupId clears to persist.
 */
export const planServiceGroupCleanupOnDelete = ({
  services,
  serviceId,
}: {
  services: TeamService[];
  serviceId: string;
}): { partnerUpdates: { id: string; serviceGroupId?: string }[] } => {
  const groupId = services.find(
    (service) => service.serviceId === serviceId,
  )?.serviceGroupId;
  if (!groupId) return { partnerUpdates: [] };
  const remaining = services.filter(
    (service) =>
      service.serviceGroupId === groupId && service.serviceId !== serviceId,
  );
  if (remaining.length > 1) return { partnerUpdates: [] };
  return {
    partnerUpdates: remaining.map((service) => ({
      id: service.serviceId,
      serviceGroupId: undefined,
    })),
  };
};

export const createEmptyServiceDraft = (): Partial<ServiceTime> => ({
  name: "",
  timerType: "countdown",
  reccurence: "weekly",
  time: "10:00",
  dayOfWeek: 0,
  daysOfWeek: [],
  ordinal: 1,
  weekday: 3,
});

export const buildServiceTimeUpdate = (
  draft: Partial<ServiceTime>,
  existing?: ServiceTime | null,
): ServiceTime => {
  const recurrence = draft.reccurence || "weekly";
  const base: ServiceTime = {
    id: existing?.id || generateRandomId(),
    name: String(draft.name || "").trim(),
    timerType: "countdown",
    ...(existing
      ? {
          color: existing.color,
          background: existing.background,
          position: existing.position,
          nameFontSize: existing.nameFontSize,
          timeFontSize: existing.timeFontSize,
          shouldShowName: existing.shouldShowName,
        }
      : DEFAULT_SERVICE_TIME_COUNTDOWN_APPEARANCE),
    positionRequirements:
      draft.positionRequirements ?? existing?.positionRequirements,
    defaultPlanTemplateId: draft.defaultPlanTemplateId || undefined,
    planningCenterServiceTypeId:
      "planningCenterServiceTypeId" in draft
        ? String(draft.planningCenterServiceTypeId || "").trim() || undefined
        : existing?.planningCenterServiceTypeId,
    serviceGroupId: draft.serviceGroupId,
    archivedAt: existing?.archivedAt || null,
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    reccurence: recurrence,
  };

  const bounds =
    recurrence === "one_time"
      ? {}
      : {
          startDateISO: draft.startDateISO || undefined,
          endDateISO: draft.endDateISO || undefined,
        };

  if (recurrence === "one_time") {
    return { ...base, dateTimeISO: draft.dateTimeISO || "" };
  }
  if (recurrence === "multi_weekly") {
    return {
      ...base,
      daysOfWeek: draft.daysOfWeek || [],
      ...bounds,
    };
  }
  if (recurrence === "monthly") {
    return {
      ...base,
      ordinal: (draft.ordinal as MonthWeekOrdinal) || 1,
      weekday: (draft.weekday as Weekday) ?? 3,
      time: draft.time || "10:00",
      ...bounds,
    };
  }
  return {
    ...base,
    dayOfWeek: (draft.dayOfWeek as Weekday) ?? 0,
    time: draft.time || "10:00",
    ...bounds,
  };
};

const pluralize = (count: number, noun: string, plural = `${noun}s`) =>
  `${count} ${count === 1 ? noun : plural}`;

/**
 * How many schedule cells assign this member on one team's schedules. Used to
 * warn before dropping them from a roster: leaving a team does not clear their
 * assignments, so an operator should know what stays behind.
 *
 * Schedules the bootstrap sent as summaries carry no cells, so their
 * precomputed counts stand in — the same discipline `describeDeletionImpacts`
 * uses, since a warning that only counts what happens to be loaded is worse
 * than no warning.
 */
export const countMemberAssignmentsOnTeam = (
  memberId: string,
  teamId: string,
  schedules: TeamsData["schedules"],
) =>
  schedules
    .filter((schedule) => schedule.teamId === teamId)
    .reduce((total, schedule) => {
      if (!isHydratedSchedule(schedule)) {
        return total + (schedule.assignmentCounts?.byMemberId[memberId] || 0);
      }
      return (
        total +
        countScheduleAssignmentsForMember(schedule.assignments, memberId)
      );
    }, 0);

const joinNames = (names: string[], max = 3) => {
  const named = names.filter(Boolean);
  const shown = named.slice(0, max);
  const extra = named.length - shown.length;
  if (shown.length === 0) return "";
  return extra > 0 ? `${shown.join(", ")} +${extra} more` : shown.join(", ");
};

const withNames = (label: string, names: string[]) => {
  const list = joinNames(names);
  return list ? `${label} (${list})` : label;
};

/**
 * Human-readable list of side effects a permanent deletion will cause, mirroring
 * the server cascade in authService.js (`cascadeTeamEntityDeletion`). Positions and
 * members are scrubbed from teams/assignments; teams and services have no
 * cascade, so schedules that reference them are left orphaned — we surface that.
 */
export const describeDeletionImpacts = (
  kind: "position" | "member" | "team" | "service",
  id: string,
  data: TeamsData,
): string[] => {
  const impacts: string[] = [];

  // Counts assignment cells across every schedule. Schedules the bootstrap sent
  // as summaries have no cells to walk, so their precomputed counts are used
  // instead — the warning shown before a destructive delete must be exact, not
  // just "what happens to be loaded".
  const countCells = (
    predicate: (cellKey: string, cell: TeamScheduleCellAssignment) => boolean,
    fromCounts: (
      counts: NonNullable<TeamScheduleSummary["assignmentCounts"]>,
    ) => number,
  ) => {
    let count = 0;
    data.schedules.forEach((schedule) => {
      if (!isHydratedSchedule(schedule)) {
        count += schedule.assignmentCounts
          ? fromCounts(schedule.assignmentCounts)
          : 0;
        return;
      }
      Object.values(schedule.assignments || {}).forEach((row) => {
        if (!row) return;
        Object.entries(row).forEach(([cellKey, cell]) => {
          if (predicate(cellKey, cell)) count += 1;
        });
      });
    });
    return count;
  };

  // Downstream effects shared by deleting a position (or all of a team's positions).
  const positionSetImpacts = (positionIds: string[]): string[] => {
    const positionIdSet = new Set(positionIds);
    if (positionIdSet.size === 0) return [];
    const lines: string[] = [];
    const members = data.members.filter((member) =>
      (member.positionIds || []).some((positionId) =>
        positionIdSet.has(positionId),
      ),
    );
    const services = data.services.filter((service) =>
      (service.positionRequirements || []).some((req) =>
        positionIdSet.has(req.positionId),
      ),
    );
    const assignmentCount = countCells(
      (cellKey, cell) => {
        const slot = parseSlotKey(cellKey);
        return Boolean(
          slot &&
          positionIdSet.has(slot.positionId) &&
          getCellMemberIds(cell).length > 0,
        );
      },
      (counts) =>
        [...positionIdSet].reduce(
          (total, positionId) => total + (counts.byPositionId[positionId] || 0),
          0,
        ),
    );
    if (members.length) {
      lines.push(`Unassigned from ${pluralize(members.length, "member")}`);
    }
    if (services.length) {
      lines.push(
        withNames(
          `Removed from position requirements on ${pluralize(services.length, "service")}`,
          services.map((service) => service.name),
        ),
      );
    }
    if (assignmentCount) {
      lines.push(
        `Cleared from ${pluralize(assignmentCount, "schedule assignment")}`,
      );
    }
    return lines;
  };

  if (kind === "position") {
    impacts.push(...positionSetImpacts([id]));
  }

  if (kind === "member") {
    const teams = data.teams.filter((team) =>
      (team.memberIds || []).includes(id),
    );
    const assignmentCount = countCells(
      (_cellKey, cell) => getCellMemberIds(cell).includes(id),
      (counts) => counts.byMemberId[id] || 0,
    );
    if (teams.length) {
      impacts.push(
        withNames(
          `Removed from ${pluralize(teams.length, "team")}`,
          teams.map((team) => team.name),
        ),
      );
    }
    if (assignmentCount) {
      impacts.push(
        `Cleared from ${pluralize(assignmentCount, "schedule assignment")}`,
      );
    }
  }

  if (kind === "team") {
    // Deleting a team deletes its owned positions, which cascade to members,
    // service requirements, and assignments.
    const ownedPositions = data.positions.filter(
      (position) => position.teamId === id,
    );
    if (ownedPositions.length) {
      impacts.push(
        withNames(
          `Deletes ${pluralize(ownedPositions.length, "position")}`,
          ownedPositions.map((position) => position.name),
        ),
      );
    }
    impacts.push(
      ...positionSetImpacts(
        ownedPositions.map((position) => position.positionId),
      ),
    );
    const schedules = data.schedules.filter(
      (schedule) => schedule.teamId === id,
    );
    if (schedules.length) {
      impacts.push(
        withNames(
          `${pluralize(schedules.length, "schedule")} will lose this team and stop showing assignments`,
          schedules.map((schedule) => schedule.name),
        ),
      );
    }
  }

  if (kind === "service") {
    const schedules = data.schedules.filter(
      (schedule) =>
        (schedule.serviceIds || []).includes(id) ||
        (schedule.occurrences || []).some(
          (occurrence) => occurrence.serviceId === id,
        ),
    );
    if (schedules.length) {
      impacts.push(
        withNames(
          `${pluralize(schedules.length, "schedule")} include this service and will lose its dates`,
          schedules.map((schedule) => schedule.name),
        ),
      );
    }
  }

  return impacts;
};

export { getApiErrorMessage } from "../../utils/apiErrorToast";

export { emptyData };
