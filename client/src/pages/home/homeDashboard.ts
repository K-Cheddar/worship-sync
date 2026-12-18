import type { MyScheduleOccurrence, MyScheduleServing } from "../../api/auth";
import type { TeamScheduleOccurrence } from "../../api/authTypes";
import type { ServiceTime } from "../../types";
import type { ServicePlanSummary } from "../../types/servicePlan";
import { calendarDateInTimeZone, getOccurrenceDate } from "../../utils/teamScheduleOccurrences";
import { getServicePlanKey } from "../../utils/servicePlanKeys";
import {
  listCurrentServiceOccurrences,
  pickCurrentServiceOccurrence,
  resolveCurrentServiceOccurrence,
} from "../../utils/currentServiceResolution";

const ISO_DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

const getLocalDateKey = (now: Date, timeZone?: string | null) => {
  const localTimeZone = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  try {
    return calendarDateInTimeZone(now, localTimeZone);
  } catch {
    return calendarDateInTimeZone(now, "UTC");
  }
};

export const getNextUserAssignmentSlots = (
  occurrence: MyScheduleOccurrence,
): MyScheduleServing[] => occurrence.serving.filter((slot) =>
  slot.isMe && (slot.isPrimary !== true || slot.response !== "declined"),
);

export const getNextUserAssignment = (
  occurrences: MyScheduleOccurrence[],
  now = new Date(),
): MyScheduleOccurrence | null => occurrences
  .filter((occurrence) =>
    getNextUserAssignmentSlots(occurrence).length > 0 &&
    Number.isFinite(Date.parse(occurrence.startsAt)) &&
    Date.parse(occurrence.startsAt) > now.getTime(),
  )
  .sort((left, right) => Date.parse(left.startsAt) - Date.parse(right.startsAt))[0] ?? null;

export const getPendingUserAssignments = (
  occurrences: MyScheduleOccurrence[],
  now = new Date(),
): MyScheduleOccurrence[] => occurrences
  .filter((occurrence) =>
    Number.isFinite(Date.parse(occurrence.startsAt)) &&
    Date.parse(occurrence.startsAt) > now.getTime() &&
    occurrence.serving.some((slot) =>
      slot.isMe && slot.isPrimary && slot.response === "pending",
    ),
  )
  .sort((left, right) => Date.parse(left.startsAt) - Date.parse(right.startsAt));

export const getUpcomingScheduledService = (
  services: ServiceTime[],
  now = new Date(),
  timeZone = "UTC",
): TeamScheduleOccurrence | null => listCurrentServiceOccurrences(
  services,
  now.getTime(),
  { lookbackDays: 0, lookaheadDays: 400, timeZone },
).find((occurrence) => Date.parse(occurrence.startsAt) > now.getTime()) ?? null;

/** Fallback for a saved dated plan whose recurring service definition is gone. */
export const getUpcomingServicePlan = (
  plans: ServicePlanSummary[],
  now = new Date(),
  timeZone?: string | null,
): ServicePlanSummary | null => {
  const today = getLocalDateKey(now, timeZone);
  return plans
    .filter((plan) => {
      if (!ISO_DATE_KEY.test(plan.date)) return false;
      if (plan.startsAt) {
        const startsAt = Date.parse(plan.startsAt);
        return Number.isFinite(startsAt) && startsAt > now.getTime();
      }
      return plan.date >= today;
    })
    .sort((left, right) => {
      const leftTime = left.startsAt ? Date.parse(left.startsAt) : Date.parse(`${left.date}T12:00:00.000Z`);
      const rightTime = right.startsAt ? Date.parse(right.startsAt) : Date.parse(`${right.date}T12:00:00.000Z`);
      return leftTime - rightTime || left.planKey.localeCompare(right.planKey);
    })[0] ?? null;
};

export const getCurrentServiceCandidate = (
  services: ServiceTime[],
  now = new Date(),
  timeZone = "UTC",
): TeamScheduleOccurrence | null => {
  const occurrences = listCurrentServiceOccurrences(
    services,
    now.getTime(),
    { lookbackDays: 2, lookaheadDays: 1, timeZone },
  );
  const resolution = resolveCurrentServiceOccurrence(occurrences, now.getTime(), timeZone);
  // This time-based candidate only selects one exact plan to inspect. It never
  // labels the service active; Home waits for the saved plan's live state.
  return resolution.reason === "in-progress" ? resolution.occurrence : null;
};

/** The automatic occurrence selected when Current Service Workspace opens. */
export const getCurrentServiceWorkspaceCandidate = (
  services: ServiceTime[],
  now = new Date(),
  timeZone = "UTC",
): TeamScheduleOccurrence | null => pickCurrentServiceOccurrence(
  listCurrentServiceOccurrences(services, now.getTime(), {
    lookbackDays: 2,
    lookaheadDays: 7,
    timeZone,
  }),
  now.getTime(),
);

export const getPlanForOccurrence = (
  plans: ServicePlanSummary[],
  occurrence: TeamScheduleOccurrence,
): ServicePlanSummary | null => {
  const planKey = getServicePlanKey(occurrence);
  return plans.find((plan) => plan.planKey === planKey) ?? null;
};

const serviceIdsMatch = (left: readonly string[], right: readonly string[]) => {
  if (!left.length || left.length !== right.length) return false;
  const rightIds = new Set(right);
  return left.every((id) => rightIds.has(id));
};

export const homeOccurrenceMatches = (
  service: TeamScheduleOccurrence,
  assignment: Pick<MyScheduleOccurrence, "occurrenceId" | "serviceIds" | "date">,
) => {
  if (!assignment.date || getOccurrenceDate(service) !== assignment.date) return false;
  if (service.occurrenceId && service.occurrenceId === assignment.occurrenceId) return true;
  return serviceIdsMatch(
    service.serviceIds?.length ? service.serviceIds : [service.serviceId],
    assignment.serviceIds,
  );
};

export const isServicePlanMarkedLive = (
  snapshot: { service?: { live?: { mode?: string } } } | null | undefined,
): boolean => snapshot?.service?.live?.mode === "manual" ||
  snapshot?.service?.live?.mode === "anchored";

export type HomeDashboardIdentity = {
  loginState?: string | null;
  sessionKind?: string | null;
  churchId?: string | null;
  userId?: string | null;
  hostId?: string | null;
  database?: string | null;
  role?: string | null;
  access?: string | null;
  controllerAccess?: string | null;
  canViewTeams?: boolean;
  canViewServices?: boolean;
  canEditServices?: boolean;
  permissions?: {
    teams?: string | null;
    services?: string | null;
    teamScopes?: Record<string, string> | null;
  } | null;
};

export const getHomeDashboardOwnerKey = (identity: HomeDashboardIdentity) =>
  JSON.stringify([
    identity.loginState ?? "",
    identity.sessionKind ?? "",
    identity.churchId ?? "",
    identity.userId ?? "",
    identity.hostId ?? "",
    identity.database ?? "",
    identity.role ?? "",
    identity.access ?? "",
    identity.controllerAccess ?? "",
    identity.canViewTeams === true,
    identity.canViewServices === true,
    identity.canEditServices === true,
    identity.permissions?.teams ?? "",
    identity.permissions?.services ?? "",
    Object.entries(identity.permissions?.teamScopes ?? {}).sort(([left], [right]) => left.localeCompare(right)),
  ]);

export const formatHomeServiceDate = (
  dateValue: string,
  timeZone?: string | null,
): string => {
  const isDateOnly = ISO_DATE_KEY.test(dateValue);
  const value = isDateOnly ? `${dateValue}T12:00:00.000Z` : dateValue;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date to be confirmed";
  return date.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(isDateOnly ? { timeZone: "UTC" } : timeZone ? { timeZone } : {}),
  });
};

export const formatHomeServiceTime = (
  startsAt: string,
  timeZone?: string | null,
): string => {
  const date = new Date(startsAt);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    ...(timeZone ? { timeZone } : {}),
  });
};

export const getLocalHomeDateKey = getLocalDateKey;
