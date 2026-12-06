import type { MyScheduleOccurrence } from "../../api/auth";
import type { ServicePlanSummary } from "../../types/servicePlan";
import { calendarDateInTimeZone } from "../../utils/teamScheduleOccurrences";

const ISO_DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

const getLocalDateKey = (now: Date, timeZone?: string | null) => {
  const localTimeZone = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  try {
    return calendarDateInTimeZone(now, localTimeZone);
  } catch {
    return calendarDateInTimeZone(now, "UTC");
  }
};

export const getUpcomingServicePlan = (
  plans: ServicePlanSummary[],
  now = new Date(),
  timeZone?: string | null,
): ServicePlanSummary | null => {
  const today = getLocalDateKey(now, timeZone);
  const upcoming = plans.filter((plan) => {
    if (plan.startsAt) {
      const startsAt = Date.parse(plan.startsAt);
      return Number.isFinite(startsAt) && startsAt > now.getTime();
    }
    return ISO_DATE_KEY.test(plan.date) && plan.date >= today;
  });

  return upcoming.sort((left, right) => {
    const dateOrder = left.date.localeCompare(right.date);
    if (dateOrder !== 0) return dateOrder;

    const leftStart = Date.parse(left.startsAt || "");
    const rightStart = Date.parse(right.startsAt || "");
    const leftHasStart = Number.isFinite(leftStart);
    const rightHasStart = Number.isFinite(rightStart);
    if (leftHasStart && rightHasStart) return leftStart - rightStart;
    if (leftHasStart) return -1;
    if (rightHasStart) return 1;
    return left.planKey.localeCompare(right.planKey);
  })[0] ?? null;
};

export const getNextUserAssignment = (
  occurrences: MyScheduleOccurrence[],
  now = new Date(),
): MyScheduleOccurrence | null => occurrences
  .filter((occurrence) =>
    occurrence.serving.some((slot) => slot.isMe === true) &&
    Number.isFinite(Date.parse(occurrence.startsAt)) &&
    Date.parse(occurrence.startsAt) > now.getTime(),
  )
  .sort((left, right) => Date.parse(left.startsAt) - Date.parse(right.startsAt))[0] ?? null;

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
