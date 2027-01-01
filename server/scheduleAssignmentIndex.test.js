import test from "node:test";
import assert from "node:assert/strict";
import {
  scheduleAssignmentIndexFields,
  scheduleAssignedMemberIds,
  scheduleOccurrenceIds,
  scheduleQueryIndexFields,
  withScheduleAssignmentIndex,
} from "./scheduleAssignmentIndex.js";

test("schedule assignment index includes unique primary, shadow, and legacy holders", () => {
  const assignments = {
    first: {
      primary: "member-a",
      shadow: {
        primaryMemberId: "member-b",
        shadows: [{ memberId: "member-c" }, { memberId: "member-a" }],
      },
      empty: { primaryMemberId: "", shadows: [null, {}] },
    },
    second: { legacy: "member-d" },
  };

  assert.deepEqual(scheduleAssignedMemberIds(assignments), [
    "member-a", "member-b", "member-c", "member-d",
  ]);
  assert.deepEqual(
    withScheduleAssignmentIndex({ assignments }).assignedMemberIds,
    ["member-a", "member-b", "member-c", "member-d"],
  );
});

test("schedule assignment index is empty for legacy empty or malformed assignment maps", () => {
  assert.deepEqual(scheduleAssignedMemberIds({}), []);
  assert.deepEqual(scheduleAssignedMemberIds(null), []);
  assert.deepEqual(withScheduleAssignmentIndex({}).assignedMemberIds, []);
});

test("schedule occurrence index contains unique exact occurrence ids", () => {
  const schedule = {
    assignments: { "occurrence-a": { primary: "member-a" } },
    occurrences: [
      { occurrenceId: "occurrence-a" },
      { occurrenceId: "occurrence-b" },
      { occurrenceId: "occurrence-a" },
      {},
      { occurrenceId: 17 },
    ],
  };
  assert.deepEqual(scheduleOccurrenceIds(schedule.occurrences), [
    "occurrence-a", "occurrence-b",
  ]);
  assert.deepEqual(scheduleAssignmentIndexFields(schedule), {
    assignedMemberIds: ["member-a"],
    occurrenceIds: ["occurrence-a", "occurrence-b"],
  });
  assert.deepEqual(withScheduleAssignmentIndex(schedule).occurrenceIds, [
    "occurrence-a", "occurrence-b",
  ]);
});

test("query index repairs missing occurrence records from assignment keys and expands for moved dates", () => {
  const schedule = {
    startDate: "2026-12-01",
    endDate: "2026-12-31",
    assignments: {
      "service-a@2027-01-02": { primary: "member-a" },
      "service-b@2026-12-24": { primary: "member-b" },
    },
    occurrences: [{ occurrenceId: "service-b@2026-12-24", startsAt: "2026-12-25T00:30:00.000Z" }],
  };
  assert.deepEqual(scheduleQueryIndexFields(schedule, "America/New_York"), {
    assignedMemberIds: ["member-a", "member-b"],
    occurrenceIds: ["service-b@2026-12-24", "service-a@2027-01-02"],
    startDate: "2026-12-01",
    endDate: "2027-01-02",
  });
  assert.deepEqual(withScheduleAssignmentIndex(schedule, "America/New_York"), {
    ...schedule,
    assignedMemberIds: ["member-a", "member-b"],
    occurrenceIds: ["service-b@2026-12-24", "service-a@2027-01-02"],
    endDate: "2027-01-02",
  });
});

test("query index dates use the church-local day and report unrecoverable periods", () => {
  const schedule = {
    occurrences: [{ occurrenceId: "legacy", startsAt: "2027-01-01T00:30:00.000Z" }],
  };
  assert.deepEqual(scheduleQueryIndexFields(schedule, "America/New_York"), {
    assignedMemberIds: [],
    occurrenceIds: ["legacy"],
    startDate: "2026-12-31",
    endDate: "2026-12-31",
  });
  assert.equal(scheduleQueryIndexFields({ assignments: { undated: { primary: "member-a" } } }), null);
});

test("query index uses a moved occurrence's actual church-local date, not its original logical ID date", () => {
  const moved = {
    startDate: "2026-10-03",
    endDate: "2026-10-03",
    assignments: { "sabbath@2026-10-03": { primary: "member-a" } },
    occurrences: [{
      occurrenceId: "sabbath@2026-10-03",
      logicalOccurrenceId: "sabbath@2026-10-03",
      originalServiceDate: "2026-10-03",
      serviceId: "sabbath",
      serviceDate: "2026-10-10",
      startsAt: "2026-10-10T14:00:00.000Z",
    }],
  };
  assert.deepEqual(scheduleQueryIndexFields(moved, "America/New_York"), {
    assignedMemberIds: ["member-a"],
    occurrenceIds: ["sabbath@2026-10-03"],
    startDate: "2026-10-03",
    endDate: "2026-10-10",
  });
});
