import { getOccurrenceDate } from "../../../utils/teamScheduleOccurrences";
import { isMemberAvailableOnDate } from "../memberPreferences";
import type { TeamRecord, TeamScheduleOccurrence, TeamBlockoutDateRange, TeamRosterMember, TeamSchedule, TeamScheduleCellAssignment, TeamScheduleShadowAssignment } from "../../../api/authTypes";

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

export const getCellPrimaryMemberId = (
  cell?: TeamScheduleCellAssignment | null,
) => normalizeAssignmentCell(cell).primaryMemberId;

export const getCellMemberIds = (cell?: TeamScheduleCellAssignment | null) => {
  const normalized = normalizeAssignmentCell(cell);
  return [
    normalized.primaryMemberId,
    ...normalized.shadows.map((shadow) => shadow.memberId),
  ].filter(Boolean);
};

/** Counts distinct people on a schedule, including shadow and reverse-shadow training assignments. */
export const countDistinctScheduledPeople = (assignments: TeamSchedule["assignments"] | undefined) => {
  const people = new Set<string>();
  Object.values(assignments || {}).forEach((row) => {
    Object.values(row || {}).forEach((cell) => {
      getCellMemberIds(cell).forEach((memberId) => people.add(memberId));
    });
  });
  return people.size;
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

export const memberName = (
  member?: (Pick<TeamRosterMember, "firstName" | "lastName"> &
    Partial<Pick<TeamRosterMember, "title">>) | null,
) => {
  if (!member) return "Unassigned";
  return `${member.title || ""} ${member.firstName} ${member.lastName}`.trim();
};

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

export const scheduleAssignmentIssue = (
  member: TeamRosterMember | undefined,
  occurrence: TeamScheduleOccurrence | undefined,
  team: Pick<TeamRecord, "memberIds"> | null | undefined,
  positionId: string,
  timeZone: string,
  assignmentKind: "primary" | "shadow" | "reverse_shadow" = "primary",
) => {
  if (!member || !occurrence || !team) return "Not available";
  if (member.archivedAt) return "Member archived";
  if (!team.memberIds.includes(member.memberId)) return "Not on this team";
  if (assignmentKind !== "shadow" && !(member.positionIds || []).includes(positionId)) return "Not eligible for this position";
  const date = getOccurrenceDate(occurrence, timeZone);
  if (serviceDateBlockedOut(member, date)) return "Blocked out";
  if (!isMemberAvailableOnDate(member, date)) return "Unavailable this week of the month";
  return "";
};
