import type { AcceptPendingAssignmentsResponse, MyScheduleOccurrence } from "../api/auth";
import type { TeamRosterMember } from "../api/authTypes";

export type MyScheduleMember = Pick<TeamRosterMember, "memberId" | "churchId" | "firstName" | "lastName" | "blockoutDates" | "updatedAt">;
export type VolunteerAvailabilityRequest = {
  recipientId: string; formId: string; name: string; responseDeadline: string;
  availabilityMessage: string; respondedAt: string;
  occurrences: { occurrenceId: string; name: string; startsAt: string }[];
  availability: Record<string, "available" | "unavailable">;
};
export type VolunteerBulkResult = AcceptPendingAssignmentsResponse;
export type ScheduleDateRange = { start: string; end: string };
export type MyScheduleOperations = {
  load: (range?: ScheduleDateRange, occurrenceId?: string) => Promise<{ success: boolean; serviceTimeZone?: string; churchName?: string; range?: ScheduleDateRange | null; member: MyScheduleMember | null; occurrences: MyScheduleOccurrence[] }>;
  respond: (body: { scheduleId: string; occurrenceId: string; cellKey: string; response: "accepted" | "declined" }) => Promise<{ success: boolean; response: "accepted" | "declined" }>;
  saveBlockouts: (ranges: TeamRosterMember["blockoutDates"], expectedUpdatedAt: string) => Promise<{ success: boolean; member: MyScheduleMember }>;
  acceptUnanswered: (afterScheduleId?: string, range?: ScheduleDateRange) => Promise<VolunteerBulkResult>;
};

export type PersonalScheduleAccess = {
  churchId: string; memberId: string; churchName?: string; operations: MyScheduleOperations;
};
