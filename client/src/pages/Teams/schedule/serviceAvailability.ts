import { resolveOccurrenceIdentity } from "../../../utils/teamScheduleOccurrences";

type AvailabilityMember = {
  serviceAvailability?: Record<string, "available" | "unavailable" | undefined>;
};

type SchedulingOccurrence = {
  occurrenceId: string;
  serviceId?: string;
  serviceIds?: string[];
  groupId?: string;
  serviceDate?: string;
  startsAt?: string;
};

/**
 * Preserve the exact occurrence answer and also recognize an older individual
 * answer when the saved schedule proves that service is part of this group/date.
 */
export const hasUnavailableAvailabilityAnswer = (
  member: AvailabilityMember | undefined,
  occurrence: SchedulingOccurrence | undefined,
  serviceTimeZone: string,
) => getServiceAvailabilityAnswer(member, occurrence, serviceTimeZone) === "unavailable";

export const getServiceAvailabilityAnswer = (
  member: AvailabilityMember | undefined,
  occurrence: SchedulingOccurrence | undefined,
  serviceTimeZone: string,
): "available" | "unavailable" | undefined => {
  if (!member || !occurrence) return undefined;
  const direct = member.serviceAvailability?.[occurrence.occurrenceId];
  if (direct === "available" || direct === "unavailable") return direct;
  if (!occurrence.groupId) return undefined;
  const identity = resolveOccurrenceIdentity(occurrence, serviceTimeZone);
  if (!identity?.groupId) return undefined;
  const answers = identity.serviceIds
    .map((serviceId) => member.serviceAvailability?.[`${serviceId}@${identity.serviceDate}`])
    .filter((answer): answer is "available" | "unavailable" =>
      answer === "available" || answer === "unavailable",
    );
  if (answers.includes("unavailable")) return "unavailable";
  return answers.includes("available") ? "available" : undefined;
};
