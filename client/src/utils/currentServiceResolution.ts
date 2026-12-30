import type { TeamScheduleOccurrence, TeamService } from "../api/authTypes";
import type { ServiceTime } from "../types";
import { calendarDateInTimeZone, generateScheduleOccurrences } from "./teamScheduleOccurrences";
import { serverDate } from "./serverTime";

export const CURRENT_SERVICE_RUN_WINDOW_MS = 3 * 60 * 60 * 1000;
export const CURRENT_SERVICE_LOOKBACK_DAYS = 2;
export const CURRENT_SERVICE_LOOKAHEAD_DAYS = 7;
export const CURRENT_SERVICE_RECENT_GRACE_MS = 90 * 60 * 1000;

export type CurrentServiceOccurrenceWindow = {
  lookbackDays?: number;
  lookaheadDays?: number;
  timeZone?: string;
};

export type CurrentServiceResolutionReason =
  | "in-progress"
  | "upcoming-today"
  | "recently-ended"
  | "upcoming"
  | "none";

export interface CurrentServiceResolution {
  occurrence: TeamScheduleOccurrence | null;
  reason: CurrentServiceResolutionReason;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const occurrenceTime = (occurrence: TeamScheduleOccurrence): number =>
  Date.parse(occurrence.startsAt);

const compareOccurrences = (
  left: TeamScheduleOccurrence,
  right: TeamScheduleOccurrence,
): number => {
  const timeDifference = occurrenceTime(left) - occurrenceTime(right);
  return timeDifference || left.occurrenceId.localeCompare(right.occurrenceId);
};

const serviceDayKey = (timestampMs: number, timeZone: string): string =>
  calendarDateInTimeZone(new Date(timestampMs), timeZone);

const sortedFiniteOccurrences = (
  occurrences: TeamScheduleOccurrence[],
): TeamScheduleOccurrence[] =>
  occurrences
    .filter((occurrence) => Number.isFinite(occurrenceTime(occurrence)))
    .slice()
    .sort(compareOccurrences);

const toTeamService = (service: ServiceTime): TeamService => ({
  ...service,
  serviceId: (
    service as ServiceTime & Partial<Pick<TeamService, "serviceId">>
  ).serviceId || service.id,
  churchId: (
    service as ServiceTime & Partial<Pick<TeamService, "churchId">>
  ).churchId || "",
});

export const listCurrentServiceOccurrences = (
  services: ServiceTime[],
  nowMs = Date.now(),
  window: CurrentServiceOccurrenceWindow = {},
): TeamScheduleOccurrence[] => {
  const activeServices = services
    .filter((service) => !service.archivedAt)
    .map(toTeamService);
  if (activeServices.length === 0) return [];
  const lookbackDays = Math.max(
    0,
    window.lookbackDays ?? CURRENT_SERVICE_LOOKBACK_DAYS,
  );
  const lookaheadDays = Math.max(
    0,
    window.lookaheadDays ?? CURRENT_SERVICE_LOOKAHEAD_DAYS,
  );
  const timeZone = window.timeZone || "UTC";
  const startDate = calendarDateInTimeZone(
    new Date(nowMs - lookbackDays * DAY_MS),
    timeZone,
  );
  const endDate = calendarDateInTimeZone(
    new Date(nowMs + lookaheadDays * DAY_MS),
    timeZone,
  );
  return generateScheduleOccurrences({
    services: activeServices,
    serviceIds: activeServices.map((service) => service.serviceId),
    startDate,
    endDate,
    timeZone,
  })
    .filter((occurrence) => Number.isFinite(occurrenceTime(occurrence)))
    .sort((left, right) => occurrenceTime(left) - occurrenceTime(right));
};

export const pickCurrentServiceOccurrence = (
  occurrences: TeamScheduleOccurrence[],
  nowMs = Date.now(),
): TeamScheduleOccurrence | null => {
  let previous: TeamScheduleOccurrence | null = null;
  let previousStartsAtMs = -Infinity;
  let next: TeamScheduleOccurrence | null = null;
  let nextStartsAtMs = Infinity;

  for (const occurrence of occurrences) {
    const startsAtMs = occurrenceTime(occurrence);
    if (!Number.isFinite(startsAtMs)) continue;
    if (startsAtMs <= nowMs) {
      if (startsAtMs >= previousStartsAtMs) {
        previous = occurrence;
        previousStartsAtMs = startsAtMs;
      }
    } else if (startsAtMs < nextStartsAtMs) {
      next = occurrence;
      nextStartsAtMs = startsAtMs;
    }
  }

  if (!previous) return next;
  if (!next) return previous;

  const handoverAt = getCurrentServiceHandoverAtMs(
    previousStartsAtMs,
    nextStartsAtMs,
  );

  return nowMs < handoverAt ? previous : next;
};

/** Shared midpoint used by both recommendation and its timer boundary. */
export const getCurrentServiceHandoverAtMs = (
  previousStartsAtMs: number,
  nextStartsAtMs: number,
): number => {
  const estimatedPreviousEndMs = Math.min(
    previousStartsAtMs + CURRENT_SERVICE_RUN_WINDOW_MS,
    nextStartsAtMs,
  );
  return estimatedPreviousEndMs +
    (nextStartsAtMs - estimatedPreviousEndMs) / 2;
};

/**
 * The next instant at which pickCurrentServiceOccurrence can recommend a
 * different occurrence. Adjacent pairs use the same midpoint as the picker.
 */
export const getNextCurrentServiceRecommendationBoundaryAtMs = (
  occurrences: TeamScheduleOccurrence[],
  nowMs = serverDate().getTime(),
): number | null => {
  const sortedOccurrences = sortedFiniteOccurrences(occurrences);
  let nextBoundaryAtMs = Number.POSITIVE_INFINITY;
  for (let index = 0; index < sortedOccurrences.length - 1; index += 1) {
    const boundaryAtMs = getCurrentServiceHandoverAtMs(
      occurrenceTime(sortedOccurrences[index]),
      occurrenceTime(sortedOccurrences[index + 1]),
    );
    if (boundaryAtMs > nowMs && boundaryAtMs < nextBoundaryAtMs) {
      nextBoundaryAtMs = boundaryAtMs;
    }
  }
  return Number.isFinite(nextBoundaryAtMs) ? nextBoundaryAtMs : null;
};

/**
 * Rebuilds one occurrence from authoritative service definitions and its
 * original church-local date. This keeps a pinned viewer selection valid as
 * the rolling occurrence window moves while detecting deletes and reschedules.
 */
export const findCurrentServiceOccurrenceByIdentity = (
  services: ServiceTime[],
  occurrence: TeamScheduleOccurrence,
  timeZone = "UTC",
): TeamScheduleOccurrence | null => {
  const serviceDate = occurrence.serviceDate ||
    occurrence.occurrenceId.match(/@((?:\d{4}-\d{2}-\d{2}))$/)?.[1];
  if (!serviceDate) return null;
  const activeServices = services
    .filter((service) => !service.archivedAt)
    .map(toTeamService);
  if (activeServices.length === 0) return null;
  return generateScheduleOccurrences({
    services: activeServices,
    serviceIds: activeServices.map((service) => service.serviceId),
    startDate: serviceDate,
    endDate: serviceDate,
    timeZone,
  }).find((candidate) => candidate.occurrenceId === occurrence.occurrenceId) ?? null;
};

export const resolveCurrentServiceOccurrence = (
  occurrences: TeamScheduleOccurrence[],
  nowMs = serverDate().getTime(),
  timeZone = "UTC",
): CurrentServiceResolution => {
  const sortedOccurrences = sortedFiniteOccurrences(occurrences);
  const todayKey = serviceDayKey(nowMs, timeZone);
  const occurrence = pickCurrentServiceOccurrence(sortedOccurrences, nowMs);
  if (!occurrence) return { occurrence: null, reason: "none" };

  const startsAt = occurrenceTime(occurrence);
  if (startsAt > nowMs) {
    return {
      occurrence,
      reason:
        serviceDayKey(startsAt, timeZone) === todayKey
          ? "upcoming-today"
          : "upcoming",
    };
  }
  if (nowMs < startsAt + CURRENT_SERVICE_RUN_WINDOW_MS) {
    return { occurrence, reason: "in-progress" };
  }
  const endedAt = startsAt + CURRENT_SERVICE_RUN_WINDOW_MS;
  if (
    serviceDayKey(startsAt, timeZone) === todayKey &&
    nowMs <= endedAt + CURRENT_SERVICE_RECENT_GRACE_MS
  ) {
    return { occurrence, reason: "recently-ended" };
  }
  return { occurrence: null, reason: "none" };
};

export const findCurrentServiceOccurrence = (
  services: ServiceTime[],
  nowMs = Date.now(),
): TeamScheduleOccurrence | null =>
  pickCurrentServiceOccurrence(
    listCurrentServiceOccurrences(services, nowMs),
    nowMs,
  );

export const getCurrentServiceResolutionRecheckAtMs = (
  occurrences: TeamScheduleOccurrence[],
  nowMs = serverDate().getTime(),
  timeZone = "UTC",
): number | null => {
  const resolution = resolveCurrentServiceOccurrence(occurrences, nowMs, timeZone);
  const futureStarts = sortedFiniteOccurrences(occurrences)
    .map(occurrenceTime)
    .filter((startsAt) => startsAt > nowMs);
  const nextStart = futureStarts[0];

  if (!resolution.occurrence) return nextStart ?? null;

  const occurrenceEnd =
    occurrenceTime(resolution.occurrence) +
    CURRENT_SERVICE_RUN_WINDOW_MS +
    CURRENT_SERVICE_RECENT_GRACE_MS;
  return Math.min(
    occurrenceEnd,
    nextStart ?? Number.POSITIVE_INFINITY,
  );
};
