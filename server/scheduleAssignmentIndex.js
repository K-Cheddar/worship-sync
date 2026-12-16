export const TEAM_SCHEDULE_ASSIGNMENT_INDEX_VERSION = 3;

const isPlainDate = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};

const occurrenceServiceDate = (occurrence, timeZone) => {
  if (isPlainDate(occurrence?.serviceDate)) return occurrence.serviceDate;
  const identityDate = String(occurrence?.occurrenceId || "").match(/@(\d{4}-\d{2}-\d{2})$/)?.[1];
  if (isPlainDate(identityDate)) return identityDate;
  const startsAt = new Date(occurrence?.startsAt || "");
  if (!Number.isFinite(startsAt.getTime())) return "";
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timeZone || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(startsAt);
    const date = `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}-${parts.find((part) => part.type === "day")?.value}`;
    return isPlainDate(date) ? date : "";
  } catch {
    return "";
  }
};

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

export const scheduleOccurrenceIds = (occurrences, assignments = {}) => [...new Set(
  [
    ...(Array.isArray(occurrences) ? occurrences : []).map((occurrence) => occurrence?.occurrenceId),
    ...Object.keys(assignments && typeof assignments === "object" ? assignments : {}),
  ]
    .filter((occurrenceId) => typeof occurrenceId === "string" && occurrenceId.length > 0),
)];

export const scheduleAssignmentIndexFields = (schedule) => ({
  assignedMemberIds: scheduleAssignedMemberIds(schedule?.assignments),
  occurrenceIds: scheduleOccurrenceIds(schedule?.occurrences, schedule?.assignments),
});

/**
 * Keep parent period bounds as a superset of their actual occurrence dates.
 * Moved services and older incomplete period records otherwise disappear from
 * range and Upcoming queries that rely on Firestore inequality indexes.
 */
export const schedulePeriodIndexFields = (schedule, timeZone = "UTC") => {
  const dates = [
    ...(isPlainDate(schedule?.startDate) ? [schedule.startDate] : []),
    ...(isPlainDate(schedule?.endDate) ? [schedule.endDate] : []),
    ...(Array.isArray(schedule?.occurrences)
      ? schedule.occurrences.map((occurrence) => occurrenceServiceDate(occurrence, timeZone)).filter(Boolean)
      : []),
    ...Object.keys(schedule?.assignments && typeof schedule.assignments === "object" ? schedule.assignments : {})
      .map((occurrenceId) => occurrenceServiceDate({ occurrenceId }, timeZone))
      .filter(Boolean),
  ].sort();
  if (!dates.length) return null;
  return { startDate: dates[0], endDate: dates.at(-1) };
};

export const scheduleQueryIndexFields = (schedule, timeZone = "UTC") => {
  const period = schedulePeriodIndexFields(schedule, timeZone);
  return period
    ? { ...scheduleAssignmentIndexFields(schedule), ...period }
    : null;
};

export const withScheduleAssignmentIndex = (schedule, timeZone = "UTC") => {
  const period = schedulePeriodIndexFields(schedule, timeZone);
  return {
    ...schedule,
    ...scheduleAssignmentIndexFields(schedule),
    ...(period || {}),
  };
};
