import type { TeamRosterMember, TeamSchedule } from "../../../api/authTypes";
import { buildScheduleCommunicationRecipients, scheduleCommunicationAssignmentSnapshotKey, summarizeScheduleCommunicationRecipients } from "./scheduleCommunicationModel";

const member = (memberId: string): TeamRosterMember => ({
  memberId, churchId: "church-1", firstName: memberId, lastName: "Volunteer", positionIds: [], blockoutDates: [],
});

const baseSchedule = (): TeamSchedule => ({
  scheduleId: "schedule-1", churchId: "church-1", name: "December schedule", teamId: "team-1",
  serviceIds: ["service-1"], startDate: "2026-12-01", endDate: "2026-12-31", published: true,
  assignments: {
    occurrenceA: {
      "worship::0": { primaryMemberId: "member-a", shadows: [{ memberId: "member-b", kind: "shadow" }] },
      "sound::0": { primaryMemberId: "member-b" },
    },
    occurrenceB: { "worship::0": { primaryMemberId: "member-a" } },
  },
  occurrences: [
    { occurrenceId: "occurrenceA", serviceId: "service-1", name: "Sunday service", startsAt: "2026-12-06T15:00:00.000Z", serviceDate: "2026-12-06" },
    { occurrenceId: "occurrenceB", serviceId: "service-1", name: "Sunday service", startsAt: "2026-12-13T15:00:00.000Z", serviceDate: "2026-12-13" },
  ],
  responses: {
    occurrenceA: { "worship::0": { memberId: "member-a", response: "accepted" } },
  },
  primaryAssignmentCreatedAt: {
    occurrenceA: { "worship::0": "2026-11-20T12:00:00.000Z", "sound::0": "2026-11-20T12:00:00.000Z" },
    occurrenceB: { "worship::0": "2026-11-20T12:00:00.000Z" },
  },
});

describe("schedule communication model", () => {
  it("counts people once, uses the current holder's response, and keeps shadow roles outside coverage totals", () => {
    const schedule = baseSchedule();
    schedule.guests = [{ guestId: "guest-1", name: "Guest Volunteer" }];
    schedule.assignments.occurrenceB["sound::0"] = { primaryMemberId: "guest-1" };
    const coverage = {
      complete: true,
      issuesComplete: true,
      rows: [
        { memberId: "member-a", occurrenceId: "occurrenceA", cellKey: "worship::0", assignmentCreatedAt: "2026-11-20T12:00:00.000Z", coverageState: "covered" as const, acceptedChannels: ["email" as const], acceptedAt: "2026-12-01T12:00:00Z", deliveryStates: ["accepted"] },
        { memberId: "member-b", occurrenceId: "occurrenceA", cellKey: "sound::0", assignmentCreatedAt: "2026-11-20T12:00:00.000Z", coverageState: "failed" as const, acceptedChannels: [], acceptedAt: "", deliveryStates: ["failed"] },
      ],
    };
    const recipients = buildScheduleCommunicationRecipients({
      schedule, members: [member("member-a"), member("member-b")], positions: [
        { positionId: "worship", name: "Worship" }, { positionId: "sound", name: "Sound" },
      ], coverage, intents: [], timeZone: "America/New_York",
    });
    const memberA = recipients.find((recipient) => recipient.memberId === "member-a")!;
    const memberB = recipients.find((recipient) => recipient.memberId === "member-b")!;
    const guest = recipients.find((recipient) => recipient.memberId === "guest-1")!;

    expect(memberA.primaryAssignments).toHaveLength(2);
    expect(memberA.responseCounts).toEqual({ accepted: 1, pending: 1, declined: 0 });
    expect(memberA.hasPendingResponse).toBe(true);
    expect(memberA.contacted).toBe(true);
    expect(memberB.assignments).toHaveLength(2);
    expect(memberB.primaryAssignments).toHaveLength(1);
    expect(memberB.attention).toBe(true);
    expect(guest.guest).toBe(true);
    expect(guest.hasPendingResponse).toBe(true);
    expect(summarizeScheduleCommunicationRecipients(recipients)).toMatchObject({
      people: 3, awaitingResponse: 3, contacted: 1, needsAttention: 1,
    });
  });

  it("does not treat an incomplete coverage read as proof that a person was not contacted", () => {
    const recipients = buildScheduleCommunicationRecipients({
      schedule: baseSchedule(), members: [member("member-a"), member("member-b")],
      positions: [], coverage: { complete: false, issuesComplete: false, rows: [] }, intents: [], timeZone: "UTC",
    });
    expect(recipients.find((recipient) => recipient.memberId === "member-a")).toMatchObject({
      contacted: false, notContacted: false, coverageUnclear: true,
    });
  });

  it("uses only a response recorded by the current assignment holder", () => {
    const schedule = baseSchedule();
    schedule.assignments.occurrenceA["worship::0"] = { primaryMemberId: "member-c" };
    const recipients = buildScheduleCommunicationRecipients({
      schedule, members: [member("member-c")], positions: [], coverage: null, intents: [], timeZone: "UTC",
    });
    expect(recipients[0].primaryAssignments[0].response).toBe("pending");
  });

  it("keeps pending and declined responses visible together and treats reassignment coverage as unknown", () => {
    const schedule = baseSchedule();
    schedule.responses = {
      occurrenceA: { "worship::0": { memberId: "member-a", response: "declined" } },
    };
    const priorCoverage = {
      complete: true,
      issuesComplete: true,
      rows: [{ memberId: "member-a", occurrenceId: "occurrenceA", cellKey: "worship::0",
        assignmentCreatedAt: "2026-11-20T12:00:00.000Z", coverageState: "covered" as const,
        acceptedChannels: ["sms" as const], acceptedAt: "2026-12-01T12:00:00Z", deliveryStates: [] }],
    };
    schedule.primaryAssignmentCreatedAt!.occurrenceA!["worship::0"] = "2026-12-02T12:00:00.000Z";
    const recipient = buildScheduleCommunicationRecipients({
      schedule, members: [member("member-a")], positions: [], coverage: priorCoverage, intents: [], timeZone: "UTC",
    })[0];

    expect(recipient.responseCounts).toEqual({ accepted: 0, pending: 1, declined: 1 });
    expect(recipient.hasPendingResponse).toBe(true);
    expect(recipient.hasDeclinedResponse).toBe(true);
    expect(recipient.attention).toBe(true);
    expect(recipient.primaryAssignments[0].coverage).toBeNull();
    expect(recipient.coverageUnclear).toBe(true);
  });

  it("changes the assignment snapshot only when assignment identity or generation changes", () => {
    const schedule = baseSchedule();
    const before = scheduleCommunicationAssignmentSnapshotKey(schedule);
    schedule.name = "Renamed schedule";
    expect(scheduleCommunicationAssignmentSnapshotKey(schedule)).toBe(before);
    schedule.primaryAssignmentCreatedAt!.occurrenceA!["worship::0"] = "2026-12-02T12:00:00.000Z";
    expect(scheduleCommunicationAssignmentSnapshotKey(schedule)).not.toBe(before);
  });
});
