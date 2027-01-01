import type {
  NotificationIntent,
  ScheduleCommunicationCoverage,
  ScheduleCommunicationIssue,
  TeamRosterMember,
  TeamSchedule,
  TeamScheduleGuest,
  TeamScheduleShadowKind,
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
  shadowKind: TeamScheduleShadowKind | null;
};

export type ScheduleCommunicationRecipient = {
  memberId: string;
  name: string;
  guest: boolean;
  assignments: ScheduleCommunicationAssignment[];
  primaryAssignments: ScheduleCommunicationAssignment[];
  responseCounts: { accepted: number; pending: number; declined: number };
  acceptedEveryAssignment: boolean;
  hasPendingResponse: boolean;
  hasDeclinedResponse: boolean;
  contacted: boolean;
  notContacted: boolean;
  coverageUnclear: boolean;
  attention: boolean;
  attentionInformationIncomplete: boolean;
  communicationIssues: ScheduleCommunicationIssue[];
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

const actionableCoverageState = (state: string | undefined) =>
  ["failed", "needs_review", "waiting_to_retry"].includes(state || "");

/** Only assignment identity changes invalidate contact coverage; schedule metadata does not. */
export const scheduleCommunicationAssignmentSnapshotKey = (schedule: TeamSchedule | null | undefined) => {
  if (!schedule) return "";
  const occurrenceIdentity = new Map((schedule.occurrences || []).map((occurrence) => [
    occurrence.occurrenceId,
    [occurrence.logicalOccurrenceId || "", occurrence.groupId || "", occurrence.serviceId,
      [...(occurrence.serviceIds || [])].sort(), occurrence.startsAt],
  ]));
  const assignments = Object.entries(schedule.assignments || {}).flatMap(([occurrenceId, cells]) =>
    Object.entries(cells || {}).flatMap(([cellKey, rawCell]) => {
      const memberId = readCellPrimaryMemberId(rawCell);
      return memberId ? [[occurrenceId, cellKey, memberId,
        String(schedule.primaryAssignmentCreatedAt?.[occurrenceId]?.[cellKey] || ""),
        occurrenceIdentity.get(occurrenceId) || []]] : [];
    }),
  ).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  return JSON.stringify(assignments);
};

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
  const coverageByCell = new Map<string, ScheduleCommunicationCoverage["rows"][number] | null>();
  for (const row of coverage?.rows || []) {
    const key = coverageKey(row.occurrenceId, row.cellKey);
    if (coverageByCell.has(key)) coverageByCell.set(key, null);
    else coverageByCell.set(key, row);
  }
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
      const memberId = readCellPrimaryMemberId(rawCell);
      if (!memberId) continue;
      const parsed = parseSlotKey(cellKey);
      const currentCreatedAt = String(schedule.primaryAssignmentCreatedAt?.[occurrenceId]?.[cellKey] || "");
      const returnedCoverage = coverageByCell.get(coverageKey(occurrenceId, cellKey));
      const coverageMatchesCurrentAssignment = Boolean(returnedCoverage) &&
        returnedCoverage?.memberId === memberId &&
        String(returnedCoverage?.assignmentCreatedAt || "") === currentCreatedAt;
      const assignment: ScheduleCommunicationAssignment = {
        occurrenceId,
        cellKey,
        dateLabel: displayDate(occurrence?.serviceDate, occurrence?.startsAt, timeZone),
        occurrenceName: occurrence?.name || "Service",
        positionName: (parsed && positionById.get(parsed.positionId)) || (parsed ? parsed.positionId : "Position"),
        response: readAssignmentResponse(schedule.responses?.[occurrenceId]?.[cellKey], memberId),
        coverage: coverageMatchesCurrentAssignment ? returnedCoverage || null : null,
        shadowKind: null,
      };
      add(memberId, assignment);
      if (typeof rawCell !== "string") {
        for (const shadow of rawCell?.shadows || []) {
          add(shadow.memberId, { ...assignment, coverage: null, response: "pending", shadowKind: shadow.kind });
        }
      }
    }
  }

  return [...people.entries()].map(([memberId, person]) => {
    const guest = person.guest;
    const member = memberById.get(memberId);
    const name = guest?.name || (member ? `${member.firstName} ${member.lastName}`.trim() : "Roster member");
    const primaryAssignments = person.assignments.filter((assignment) => assignment.shadowKind === null);
    const responseCounts = primaryAssignments.reduce((summary, assignment) => {
      summary[assignment.response] += 1;
      return summary;
    }, { accepted: 0, pending: 0, declined: 0 });
    const acceptedEveryAssignment = primaryAssignments.length > 0 &&
      responseCounts.accepted === primaryAssignments.length;
    const personIntents = intents.filter((intent) => intent.memberId === memberId);
    const coverageRows = primaryAssignments.map((assignment) => assignment.coverage);
    const contacted = coverageRows.some((row) => row?.coverageState === "covered");
    const coverageUnclear = coverageRows.some((row) => !row || ["unknown", "needs_review"].includes(row.coverageState));
    const notContacted = primaryAssignments.length > 0 && Boolean(coverage?.complete) &&
      coverageRows.every((row) => Boolean(row) && row?.coverageState === "not_contacted");
    const communicationIssues = [...new Map(primaryAssignments.flatMap((assignment) =>
      (assignment.coverage?.communicationIssues || []).map((issue) => [
        `${issue.category}|${issue.channel}|${issue.intentType}|${issue.updatedAt}`,
        issue,
      ]),
    )).values()];
    const communicationProblem = communicationIssues.length > 0 || coverageRows.some((row) =>
      actionableCoverageState(row?.coverageState),
    );
    return {
      memberId,
      name,
      guest: Boolean(guest),
      assignments: person.assignments,
      primaryAssignments,
      responseCounts,
      acceptedEveryAssignment,
      hasPendingResponse: responseCounts.pending > 0,
      hasDeclinedResponse: responseCounts.declined > 0,
      contacted,
      notContacted,
      coverageUnclear,
      attention: responseCounts.declined > 0 || communicationProblem,
      attentionInformationIncomplete: !coverage || coverage.complete !== true || coverage.issuesComplete !== true ||
        coverageRows.some((row) => !row || row.coverageState === "unknown"),
      communicationIssues,
      intents: personIntents,
    };
  }).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.memberId.localeCompare(b.memberId));
};

export const summarizeScheduleCommunicationRecipients = (recipients: ScheduleCommunicationRecipient[]) => {
  const primaryRecipients = recipients.filter((recipient) => recipient.primaryAssignments.length > 0);
  return {
    people: primaryRecipients.length,
    awaitingResponse: primaryRecipients.filter((recipient) => recipient.hasPendingResponse).length,
    accepted: primaryRecipients.filter((recipient) => recipient.acceptedEveryAssignment).length,
    declined: primaryRecipients.filter((recipient) => recipient.hasDeclinedResponse).length,
    contacted: primaryRecipients.filter((recipient) => recipient.contacted).length,
    needsAttention: primaryRecipients.filter((recipient) => recipient.attention).length,
    attentionInformationIncomplete: recipients.some((recipient) =>
      recipient.primaryAssignments.length > 0 && recipient.attentionInformationIncomplete,
    ),
  };
};
