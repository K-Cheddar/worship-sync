import test from "node:test";
import assert from "node:assert/strict";
import {
  scheduleAssignmentIndexFields,
  scheduleAssignedMemberIds,
  scheduleOccurrenceIds,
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
