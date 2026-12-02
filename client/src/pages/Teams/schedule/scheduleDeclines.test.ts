import type { NotificationIntent, TeamSchedule } from "../../../api/authTypes";
import { findUpcomingDeclinedPrimarySlots, replacementInvitationStatusLabel } from "./scheduleDeclines";
import type { ScheduleSlotColumn } from "./scheduleRequirements";

const column = (slot: number): ScheduleSlotColumn => ({
  columnKey: `camera::${slot}`,
  position: { positionId: "camera", name: "Camera" },
  positionId: "camera",
  slot,
  totalSlots: 3,
  label: slot === 0 ? "Camera" : `Camera ${slot + 1}`,
});

const occurrences = [
  {
    occurrenceId: "group:sunday@2026-12-13",
    logicalOccurrenceId: "group:sunday@2026-12-13",
    groupId: "sunday",
    serviceId: "first-service",
    serviceIds: ["first-service", "second-service"],
    name: "Sunday Gathering",
    startsAt: "2026-12-13T15:00:00.000Z",
    serviceDate: "2026-12-13",
  },
  { occurrenceId: "pending@2026-12-13", serviceId: "pending", name: "Pending", startsAt: "2026-12-13T17:00:00.000Z" },
  { occurrenceId: "accepted@2026-12-13", serviceId: "accepted", name: "Accepted", startsAt: "2026-12-13T18:00:00.000Z" },
  { occurrenceId: "removed@2026-12-13", serviceId: "removed", name: "Removed", startsAt: "2026-12-13T19:00:00.000Z" },
  { occurrenceId: "past@2026-11-22", serviceId: "past", name: "Past", startsAt: "2026-11-22T15:00:00.000Z" },
];

const schedule: TeamSchedule = {
  scheduleId: "schedule-1",
  churchId: "church-1",
  teamId: "team-1",
  name: "December schedule",
  serviceIds: ["first-service", "second-service", "pending", "accepted", "removed", "past"],
  published: true,
  occurrences,
  assignments: {
    "group:sunday@2026-12-13": {
      "camera::0": { primaryMemberId: "decliner" },
      "camera::1": { primaryMemberId: "accepted-member", shadows: [{ memberId: "shadow", kind: "shadow" }] },
      "camera::2": { primaryMemberId: "", shadows: [{ memberId: "shadow-only", kind: "shadow" }] },
    },
    "pending@2026-12-13": { "camera::0": { primaryMemberId: "pending-member" } },
    "accepted@2026-12-13": { "camera::0": { primaryMemberId: "accepted-member" } },
    "removed@2026-12-13": { "camera::0": { primaryMemberId: "removed-member" } },
    "past@2026-11-22": { "camera::0": { primaryMemberId: "past-member" } },
  },
  responses: {
    "group:sunday@2026-12-13": {
      "camera::0": { memberId: "decliner", response: "declined", respondedAt: "2026-12-01T10:00:00.000Z" },
      "camera::1": { memberId: "accepted-member", response: "accepted", respondedAt: "2026-12-01T10:00:00.000Z" },
      "camera::2": { memberId: "shadow-only", response: "declined", respondedAt: "2026-12-01T10:00:00.000Z" },
    },
    "accepted@2026-12-13": { "camera::0": { memberId: "accepted-member", response: "accepted" } },
    "removed@2026-12-13": { "camera::0": { memberId: "removed-member", response: "declined" } },
    "past@2026-11-22": { "camera::0": { memberId: "past-member", response: "declined" } },
  },
};

const replacementIntent = (overrides: Partial<NotificationIntent> = {}) => ({
  intentId: "invite-1",
  churchId: "church-1",
  intentType: "replacement_request",
  sourceType: "team_schedule",
  sourceId: "schedule-1",
  sourceVersion: "",
  memberId: "candidate",
  occurrenceId: "group:sunday@2026-12-13",
  cellKey: "camera::0",
  channel: "sms",
  status: "sent",
  createdAt: "2026-12-01T10:01:00.000Z",
  updatedAt: "2026-12-01T10:01:00.000Z",
  ...overrides,
}) as NotificationIntent;

describe("findUpcomingDeclinedPrimarySlots", () => {
  it("only derives current upcoming published primary declines, including grouped service rows", () => {
    const result = findUpcomingDeclinedPrimarySlots({
      schedule,
      occurrences,
      currentOccurrenceIds: new Set([
        "group:sunday@2026-12-13",
        "pending@2026-12-13",
        "accepted@2026-12-13",
        "past@2026-11-22",
      ]),
      columns: [column(0), column(1), column(2)],
      requirementsByOccurrence: new Map(occurrences.map((item) => [item.occurrenceId, [{ positionId: "camera", count: 3 }]])),
      additionalPositionSlots: { "group:sunday@2026-12-13": ["camera::2"] },
      intents: [replacementIntent()],
      nowMs: Date.parse("2026-12-01T12:00:00.000Z"),
    });

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      occurrence: { occurrenceId: "group:sunday@2026-12-13", serviceIds: ["first-service", "second-service"] },
      holderId: "decliner",
      column: { columnKey: "camera::0" },
      replacementInvitation: { status: "sent" },
    });
  });

  it("excludes archived, unpublished, virtual, removed-team, and ambiguous schedules", () => {
    const args = {
      occurrences,
      currentOccurrenceIds: new Set(occurrences.map((item) => item.occurrenceId)),
      columns: [column(0)],
      requirementsByOccurrence: new Map(occurrences.map((item) => [item.occurrenceId, [{ positionId: "camera", count: 1 }]])),
      intents: [],
      nowMs: Date.parse("2026-12-01T12:00:00.000Z"),
    };
    for (const next of [
      { ...schedule, archivedAt: "archived" },
      { ...schedule, published: false },
      { ...schedule, scheduleId: "virtual:team-1:week" },
    ]) {
      expect(findUpcomingDeclinedPrimarySlots({ ...args, schedule: next, teamArchived: false })).toEqual([]);
    }
    expect(findUpcomingDeclinedPrimarySlots({ ...args, schedule, teamArchived: true })).toEqual([]);
  });

  it("distinguishes an unanswered original holder from a recorded decline", () => {
    const pendingSchedule: TeamSchedule = {
      ...schedule,
      responses: { ...schedule.responses, "group:sunday@2026-12-13": { "camera::0": { memberId: "decliner", response: "pending" } } },
    };
    expect(findUpcomingDeclinedPrimarySlots({
      schedule: pendingSchedule,
      occurrences: [occurrences[0]],
      currentOccurrenceIds: new Set([occurrences[0].occurrenceId]),
      columns: [column(0)],
      requirementsByOccurrence: new Map([[occurrences[0].occurrenceId, [{ positionId: "camera", count: 1 }]]]),
      intents: [],
      nowMs: Date.parse("2026-12-01T12:00:00.000Z"),
    })).toEqual([]);
  });
});

describe("replacement invitation status", () => {
  it("keeps uncertain and unresolved invitation states distinct", () => {
    expect(replacementInvitationStatusLabel(null)).toMatch(/no replacement invitation/i);
    expect(replacementInvitationStatusLabel(replacementIntent())).toMatch(/awaiting a response/i);
    expect(replacementInvitationStatusLabel(replacementIntent({ status: "unknown" }))).toMatch(/uncertain/i);
    expect(replacementInvitationStatusLabel(replacementIntent({ status: "review_required" }))).toMatch(/needs review/i);
    expect(replacementInvitationStatusLabel(replacementIntent({ replacementResolvedAt: "2026-12-01" }))).toMatch(/decline still needs attention/i);
  });
});
