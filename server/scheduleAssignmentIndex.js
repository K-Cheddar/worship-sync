export const TEAM_SCHEDULE_ASSIGNMENT_INDEX_VERSION = 2;

/** Project every primary and shadow assignment into a queryable member list. */
export const scheduleAssignedMemberIds = (assignments) => [...new Set(
  Object.values(assignments && typeof assignments === "object" ? assignments : {})
    .flatMap((row) => Object.values(row && typeof row === "object" ? row : {}))
    .flatMap((cell) => {
      if (typeof cell === "string") return cell ? [cell] : [];
      if (!cell || typeof cell !== "object") return [];
      return [
        cell.primaryMemberId,
        ...(Array.isArray(cell.shadows)
          ? cell.shadows.map((shadow) => shadow?.memberId)
          : []),
      ].filter((memberId) => typeof memberId === "string" && memberId.length > 0);
    }),
)];

export const scheduleOccurrenceIds = (occurrences) => [...new Set(
  (Array.isArray(occurrences) ? occurrences : [])
    .map((occurrence) => occurrence?.occurrenceId)
    .filter((occurrenceId) => typeof occurrenceId === "string" && occurrenceId.length > 0),
)];

export const scheduleAssignmentIndexFields = (schedule) => ({
  assignedMemberIds: scheduleAssignedMemberIds(schedule?.assignments),
  occurrenceIds: scheduleOccurrenceIds(schedule?.occurrences),
});

export const withScheduleAssignmentIndex = (schedule) => ({
  ...schedule,
  ...scheduleAssignmentIndexFields(schedule),
});
