import type { NotificationIntent, TeamSchedule, TeamScheduleOccurrence } from "../../../api/authTypes";
import type { ScheduleSlotColumn } from "./scheduleRequirements";
import { isOccurrenceStaffingSlot } from "./scheduleRequirements";
import { readAssignmentResponse, readCellPrimaryMemberId } from "./scheduleResponseState";
import { isPersistedScheduleId } from "./scheduleNotificationHistory";

export type ScheduleDeclinedSlot = {
  occurrence: TeamScheduleOccurrence;
  column: ScheduleSlotColumn;
  holderId: string;
  replacementInvitation: NotificationIntent | null;
};

const terminalInvitationStates = new Set(["accepted", "declined", "expired", "canceled", "obsolete"]);

export const isReplacementInvitationResolved = (intent: NotificationIntent | null) =>
  Boolean(intent && (intent.replacementResolvedAt || terminalInvitationStates.has(intent.replacementState || "")));

export const replacementInvitationStatusLabel = (intent: NotificationIntent | null, timeZone = "UTC") => {
  if (!intent) return "Declined; no replacement invitation prepared";
  if (intent.replacementState === "accepted") return "Volunteer accepted; assignment updated";
  if (intent.replacementState === "declined") return "Volunteer declined; invite another candidate";
  if (intent.replacementState === "expired") return "Invitation expired; invite another candidate";
  if (intent.replacementState === "canceled") return "Invitation canceled; invite another candidate";
  if (intent.replacementState === "obsolete" || intent.replacementResolvedAt) return "Vacancy changed; invite another candidate";
  if (intent.replacementState === "delivery_review_required") return "Delivery needs review before inviting again";
  if (intent.replacementState === "awaiting_response" && intent.replacementExpiresAt) {
    const expiry = new Date(intent.replacementExpiresAt);
    const when = Number.isNaN(expiry.getTime()) ? "" : expiry.toLocaleString(undefined, {
      timeZone: timeZone || "UTC", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
    });
    return `Awaiting volunteer response${when ? ` · expires ${when}` : ""}`;
  }
  if (intent.replacementState === "awaiting_response" || intent.status === "sent") return "Invitation sent; awaiting a response";
  if (intent.status === "sending") return "Invitation is sending";
  if (intent.status === "unknown" || intent.attemptOutcome === "unknown") {
    return "Invitation outcome is uncertain; review delivery history";
  }
  if (["review_required", "failed"].includes(intent.status)) return "Invitation needs review";
  if (intent.status === "retryable_failure") return "Invitation retry is pending";
  if (["preview", "ready"].includes(intent.status)) return "Invitation is ready for review";
  if (intent.status === "suppressed") return "Invitation was not sent";
  return "Invitation needs review";
};

/** Derives active declined primary slots from the schedule and current occurrence definitions. */
export const findUpcomingDeclinedPrimarySlots = ({
  schedule,
  occurrences,
  currentOccurrenceIds,
  columns,
  requirementsByOccurrence,
  additionalPositionSlots,
  intents,
  nowMs,
  teamArchived = false,
}: {
  schedule: TeamSchedule | null | undefined;
  occurrences: TeamScheduleOccurrence[];
  /** Current generated IDs prevent removed or canceled saved rows becoming active vacancies. */
  currentOccurrenceIds: Set<string>;
  columns: ScheduleSlotColumn[];
  requirementsByOccurrence: Map<string, { positionId: string; count: number }[]>;
  additionalPositionSlots?: Record<string, string[]>;
  intents: NotificationIntent[];
  nowMs: number;
  teamArchived?: boolean;
}): ScheduleDeclinedSlot[] => {
  if (!schedule || teamArchived || schedule.archivedAt || schedule.published === false || !isPersistedScheduleId(schedule.scheduleId)) return [];

  const invitationByVacancy = new Map<string, NotificationIntent>();
  intents
    .filter((intent) => intent.intentType === "replacement_request" && intent.sourceId === schedule.scheduleId)
    .sort((left, right) => String(right.updatedAt || right.createdAt || "").localeCompare(String(left.updatedAt || left.createdAt || "")))
    .forEach((intent) => {
      const key = JSON.stringify([intent.occurrenceId, intent.cellKey]);
      if (!invitationByVacancy.has(key)) invitationByVacancy.set(key, intent);
    });

  const slots: ScheduleDeclinedSlot[] = [];
  for (const occurrence of occurrences) {
    if (!currentOccurrenceIds.has(occurrence.occurrenceId)) continue;
    const startsAt = Date.parse(occurrence.startsAt || "");
    if (!Number.isFinite(startsAt) || startsAt <= nowMs) continue;
    const row = schedule.assignments?.[occurrence.occurrenceId] || {};
    for (const column of columns) {
      if (!isOccurrenceStaffingSlot(
        column,
        requirementsByOccurrence.get(occurrence.occurrenceId) || [],
        additionalPositionSlots?.[occurrence.occurrenceId],
      )) continue;
      const holderId = readCellPrimaryMemberId(row[column.columnKey]);
      if (!holderId) continue;
      const response = readAssignmentResponse(
        schedule.responses?.[occurrence.occurrenceId]?.[column.columnKey],
        holderId,
      );
      if (response !== "declined") continue;
      slots.push({
        occurrence,
        column,
        holderId,
        replacementInvitation: invitationByVacancy.get(JSON.stringify([occurrence.occurrenceId, column.columnKey])) || null,
      });
    }
  }
  return slots;
};
