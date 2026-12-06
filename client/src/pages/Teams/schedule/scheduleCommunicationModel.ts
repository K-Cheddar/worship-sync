import type {
  NotificationIntent,
  ScheduleCommunicationCoverage,
  TeamRosterMember,
  TeamSchedule,
  TeamScheduleGuest,
} from "../../../api/authTypes";
import { parseSlotKey } from "./scheduleRequirements";
import { readAssignmentResponse, readCellPrimaryMemberId } from "./scheduleResponseState";

export type ScheduleCommunicationAssignment = {
  occurrenceId: string;
  cellKey: string;
  dateLabel: string;
  occurrenceName: string;
  positionName: string;
  response: "pending" | "accepted" | "declined";
  coverage: ScheduleCommunicationCoverage["rows"][number] | null;
  shadow: boolean;
};

export type ScheduleCommunicationRecipient = {
  memberId: string;
  name: string;
  guest: boolean;
  assignments: ScheduleCommunicationAssignment[];
  primaryAssignments: ScheduleCommunicationAssignment[];
  responseState: "accepted" | "declined" | "awaiting";
  contacted: boolean;
  notContacted: boolean;
  coverageUnclear: boolean;
  attention: boolean;
  intents: NotificationIntent[];
};

const coverageKey = (occurrenceId: string, cellKey: string) => `${occurrenceId}#${cellKey}`;

const displayDate = (date: string | undefined, startsAt: string | undefined, timeZone: string) => {
  if (date) return date;
  if (!startsAt) return "Date not set";
  const parsed = new Date(startsAt);
  if (!Number.isFinite(parsed.getTime())) return "Date not set";
  return new Intl.DateTimeFormat("en", {
    month: "short", day: "numeric", year: "numeric", timeZone,
  }).format(parsed);
};

const intentNeedsAttention = (intent: NotificationIntent) =>
  ["failed", "unknown", "review_required"].includes(intent.status) ||
  intent.attemptOutcome === "unknown" ||
  ["failed", "undelivered"].includes(intent.attemptStatus || "");

export const buildScheduleCommunicationRecipients = ({
  schedule,
  members,
  positions,
  coverage,
  intents,
  timeZone,
}: {
  schedule: TeamSchedule;
  members: TeamRosterMember[];
  positions: { positionId: string; name: string }[];
  coverage: ScheduleCommunicationCoverage | null;
  intents: NotificationIntent[];
  timeZone: string;
}): ScheduleCommunicationRecipient[] => {
  const people = new Map<string, { assignments: ScheduleCommunicationAssignment[]; guest?: TeamScheduleGuest }>();
  const guests = new Map((schedule.guests || []).map((guest) => [guest.guestId, guest]));
  const memberById = new Map(members.map((member) => [member.memberId, member]));
  const positionById = new Map(positions.map((position) => [position.positionId, position.name]));
  const coverageByCell = new Map((coverage?.rows || []).map((row) => [coverageKey(row.occurrenceId, row.cellKey), row]));
  const occurrenceById = new Map((schedule.occurrences || []).map((occurrence) => [occurrence.occurrenceId, occurrence]));

  const add = (memberId: string, assignment: ScheduleCommunicationAssignment) => {
    if (!memberId) return;
    const person = people.get(memberId) || { assignments: [], guest: guests.get(memberId) };
    person.assignments.push(assignment);
    people.set(memberId, person);
  };

  for (const [occurrenceId, cells] of Object.entries(schedule.assignments || {})) {
    const occurrence = occurrenceById.get(occurrenceId);
    for (const [cellKey, rawCell] of Object.entries(cells || {})) {
      const cell = rawCell as Parameters<typeof readCellPrimaryMemberId>[0];
      const memberId = readCellPrimaryMemberId(cell);
      if (!memberId) continue;
      const parsed = parseSlotKey(cellKey);
      const assignment: ScheduleCommunicationAssignment = {
        occurrenceId,
        cellKey,
        dateLabel: displayDate(occurrence?.serviceDate, occurrence?.startsAt, timeZone),
        occurrenceName: occurrence?.name || "Service",
        positionName: (parsed && positionById.get(parsed.positionId)) || (parsed ? parsed.positionId : "Position"),
        response: readAssignmentResponse(schedule.responses?.[occurrenceId]?.[cellKey], memberId),
        coverage: coverageByCell.get(coverageKey(occurrenceId, cellKey))?.memberId === memberId
          ? coverageByCell.get(coverageKey(occurrenceId, cellKey)) || null
          : null,
        shadow: false,
      };
      add(memberId, assignment);
      if (typeof cell !== "string") {
        for (const shadow of cell?.shadows || []) {
          add(shadow.memberId, { ...assignment, coverage: null, response: "pending", shadow: true });
        }
      }
    }
  }

  return [...people.entries()].map(([memberId, person]) => {
    const guest = person.guest;
    const member = memberById.get(memberId);
    const name = guest?.name || (member ? `${member.firstName} ${member.lastName}`.trim() : "Roster member");
    const primaryAssignments = person.assignments.filter((assignment) => !assignment.shadow);
    const responses = primaryAssignments.map((assignment) => assignment.response);
    const responseState: ScheduleCommunicationRecipient["responseState"] = responses.includes("declined")
      ? "declined"
      : responses.length > 0 && responses.every((response) => response === "accepted")
        ? "accepted"
        : "awaiting";
    const personIntents = intents.filter((intent) => intent.memberId === memberId);
    const coverageRows = primaryAssignments.map((assignment) => assignment.coverage);
    const contacted = coverageRows.some((row) => row?.coverageState === "covered");
    const coverageUnclear = coverageRows.some((row) => row?.coverageState === "unknown") ||
      (!coverage?.complete && coverageRows.some((row) => !row));
    const notContacted = primaryAssignments.length > 0 && Boolean(coverage?.complete) &&
      coverageRows.every((row) => Boolean(row) && row?.coverageState === "not_contacted");
    const coverageAttention = coverageRows.some((row) =>
      row && ["failed", "needs_review", "unknown"].includes(row.coverageState),
    );
    const currentAssignmentKeys = new Set(primaryAssignments.map((assignment) => coverageKey(assignment.occurrenceId, assignment.cellKey)));
    const currentAssignmentDeliveryAttention = personIntents.some((intent) =>
      intent.cellKey && currentAssignmentKeys.has(coverageKey(intent.occurrenceId, intent.cellKey)) && intentNeedsAttention(intent),
    );
    return {
      memberId,
      name,
      guest: Boolean(guest),
      assignments: person.assignments,
      primaryAssignments,
      responseState,
      contacted,
      notContacted,
      coverageUnclear,
      attention: responseState === "declined" || coverageAttention || currentAssignmentDeliveryAttention,
      intents: personIntents,
    };
  }).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.memberId.localeCompare(b.memberId));
};

export const summarizeScheduleCommunicationRecipients = (recipients: ScheduleCommunicationRecipient[]) => {
  const primaryRecipients = recipients.filter((recipient) => recipient.primaryAssignments.length > 0);
  return {
    people: primaryRecipients.length,
    awaitingResponse: primaryRecipients.filter((recipient) => recipient.responseState === "awaiting").length,
    accepted: primaryRecipients.filter((recipient) => recipient.responseState === "accepted").length,
    declined: primaryRecipients.filter((recipient) => recipient.responseState === "declined").length,
    contacted: primaryRecipients.filter((recipient) => recipient.contacted).length,
    needsAttention: primaryRecipients.filter((recipient) => recipient.attention).length,
  };
};
