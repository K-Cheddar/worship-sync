import test from "node:test";
import assert from "node:assert/strict";
import {
  createTeamScheduleChangeBaseline,
  diffTeamScheduleChangeBaseline,
  MAX_TRACKED_SCHEDULE_ASSIGNMENT_CELLS,
  teamScheduleChangeBaselineId,
  teamScheduleChangeContentFingerprint,
} from "./teamScheduleChangeTracking.js";

const occurrence = (occurrenceId, serviceId = "service-a", changes = {}) => ({
  occurrenceId,
  logicalOccurrenceId: occurrenceId,
  serviceId,
  serviceIds: [serviceId],
  name: "Sunday Service",
  startsAt: "2026-12-13T15:00:00.000Z",
  serviceDate: "2026-12-13",
  ...changes,
});

const schedule = (changes = {}) => ({
  scheduleId: "schedule-a",
  churchId: "church-a",
  teamId: "team-a",
  updatedAt: "2026-12-01T12:00:00.000Z",
  published: true,
  occurrences: [occurrence("service-a@2026-12-13")],
  assignments: { "service-a@2026-12-13": { "camera::0": { primaryMemberId: "member-a" } } },
  primaryAssignmentCreatedAt: { "service-a@2026-12-13": { "camera::0": "2026-12-01T11:00:00.000Z" } },
  ...changes,
});

const baselineFor = (value = schedule(), positionNames = { camera: "Camera 1" }) =>
  createTeamScheduleChangeBaseline({ schedule: value, positionNames, createdAt: "2026-12-01T12:00:00.000Z" });

const diff = (baseline, value, positionNames = { camera: "Camera 1" }) =>
  diffTeamScheduleChangeBaseline({ baseline, schedule: value, positionNames });

test("change baseline stores bounded responsibility identity without contact or response data", () => {
  const saved = schedule({
    assignments: {
      "service-a@2026-12-13": {
        "camera::0": { primaryMemberId: "member-a", shadows: [{ memberId: "member-trainee", kind: "shadow" }] },
      },
    },
    responses: { "service-a@2026-12-13": { "camera::0": { response: "accepted" } } },
    guests: [{ guestId: "guest-a", name: "Guest Singer", email: "private@example.com" }],
  });
  const baseline = baselineFor(saved);
  assert.equal(baseline.assignmentSlots.length, 1);
  assert.equal(baseline.assignmentSlots[0].memberId, "member-a");
  assert.equal("email" in baseline.assignmentSlots[0], false);
  assert.equal("responses" in baseline, false);
  assert.equal("shadows" in baseline.assignmentSlots[0], false);
  assert.equal(teamScheduleChangeBaselineId("church-a", "schedule-a"), teamScheduleChangeBaselineId("church-a", "schedule-a"));
  assert.notEqual(teamScheduleChangeBaselineId("church-a", "schedule-a"), teamScheduleChangeBaselineId("church-b", "schedule-a"));
});

test("new, removed, and reassigned slots are distinguished and generation stays in identity", () => {
  const baseline = baselineFor();
  const changed = schedule({
    updatedAt: "2026-12-01T13:00:00.000Z",
    assignments: {
      "service-a@2026-12-13": {
        "camera::0": { primaryMemberId: "member-b" },
        "audio::0": { primaryMemberId: "member-c" },
      },
    },
    primaryAssignmentCreatedAt: { "service-a@2026-12-13": {
      "camera::0": "2026-12-01T12:30:00.000Z",
      "audio::0": "2026-12-01T12:40:00.000Z",
    } },
  });
  const result = diff(baseline, changed, { camera: "Camera 1", audio: "Audio" });
  assert.equal(result.changeCount, 2);
  assert.equal(result.affectedVolunteerCount, 3);
  assert.deepEqual(result.categoryCounts, {
    newAssignments: 1,
    removedAssignments: 0,
    reassignedSlots: 1,
    positionChanges: 0,
    positionNameChanges: 0,
    serviceChanges: 0,
  });
  assert.deepEqual(result.changes.find((row) => row.category === "assignment_reassigned").affectedMemberIds,
    ["member-a", "member-b"]);
});

test("add then remove and remove then restore coalesce without rewriting generation", () => {
  const baseline = baselineFor();
  const addThenRemove = schedule({ assignments: { "service-a@2026-12-13": { "camera::0": { primaryMemberId: "member-a" } } } });
  assert.equal(diff(baseline, addThenRemove).changeCount, 0);

  const restore = schedule({
    primaryAssignmentCreatedAt: { "service-a@2026-12-13": { "camera::0": "2026-12-04T12:00:00.000Z" } },
  });
  assert.equal(restore.primaryAssignmentCreatedAt["service-a@2026-12-13"]["camera::0"], "2026-12-04T12:00:00.000Z");
  assert.equal(diff(baseline, restore).changeCount, 0);
});

test("single position moves coalesce across repeated edits; reversals disappear", () => {
  const baseline = baselineFor();
  const moved = schedule({
    assignments: { "service-a@2026-12-13": { "presentation::0": { primaryMemberId: "member-a" } } },
    primaryAssignmentCreatedAt: { "service-a@2026-12-13": { "presentation::0": "2026-12-01T12:00:00.000Z" } },
  });
  const result = diff(baseline, moved, { camera: "Camera 1", presentation: "Presentation" });
  assert.equal(result.changeCount, 1);
  assert.equal(result.changes[0].category, "position_changed");
  assert.equal(result.changes[0].before.positionId, "camera");
  assert.equal(result.changes[0].after.positionId, "presentation");

  const returned = schedule({
    assignments: { "service-a@2026-12-13": { "camera::0": { primaryMemberId: "member-a" } } },
    primaryAssignmentCreatedAt: { "service-a@2026-12-13": { "camera::0": "2026-12-02T12:00:00.000Z" } },
  });
  assert.equal(diff(baseline, returned).changeCount, 0);
});

test("ambiguous multiple role changes are not invented as a single position move", () => {
  const baseline = baselineFor(schedule({
    assignments: { "service-a@2026-12-13": {
      "camera::0": { primaryMemberId: "member-a" },
      "audio::0": { primaryMemberId: "member-a" },
    } },
  }), { camera: "Camera 1", audio: "Audio" });
  const changed = schedule({
    assignments: { "service-a@2026-12-13": {
      "presentation::0": { primaryMemberId: "member-a" },
      "stream::0": { primaryMemberId: "member-a" },
    } },
  });
  const result = diff(baseline, changed, { presentation: "Presentation", stream: "Stream" });
  assert.equal(result.changeCount, 4);
  assert.equal(result.categoryCounts.positionChanges, 0);
  assert.equal(result.categoryCounts.newAssignments, 2);
  assert.equal(result.categoryCounts.removedAssignments, 2);
});

test("same-service date moves are tracked as service detail changes only when lineage is unique", () => {
  const before = schedule();
  const baseline = baselineFor(before);
  const movedDate = schedule({
    occurrences: [occurrence("service-a@2026-12-20", "service-a", {
      logicalOccurrenceId: "service-a@2026-12-20",
      serviceDate: "2026-12-20",
      startsAt: "2026-12-20T15:00:00.000Z",
    })],
    assignments: { "service-a@2026-12-20": { "camera::0": { primaryMemberId: "member-a" } } },
    primaryAssignmentCreatedAt: { "service-a@2026-12-20": { "camera::0": "2026-12-01T11:00:00.000Z" } },
  });
  const result = diff(baseline, movedDate);
  assert.equal(result.changeCount, 1);
  assert.equal(result.changes[0].category, "service_details_changed");
  assert.deepEqual(result.changes[0].fieldsChanged, ["serviceDate", "startsAt"]);

  const ambiguousBaseline = baselineFor(schedule({
    occurrences: [
      occurrence("service-a@2026-12-13", "service-a"),
      occurrence("service-a@2026-12-20", "service-a", { serviceDate: "2026-12-20", startsAt: "2026-12-20T15:00:00.000Z" }),
    ],
    assignments: {
      "service-a@2026-12-13": { "camera::0": { primaryMemberId: "member-a" } },
      "service-a@2026-12-20": { "camera::0": { primaryMemberId: "member-b" } },
    },
  }));
  const ambiguous = diff(ambiguousBaseline, schedule({
    occurrences: [occurrence("service-a@2026-12-27", "service-a", {
      serviceDate: "2026-12-27", startsAt: "2026-12-27T15:00:00.000Z",
    })],
    assignments: { "service-a@2026-12-27": { "camera::0": { primaryMemberId: "member-a" } } },
  }));
  assert.equal(ambiguous.categoryCounts.serviceChanges, 0);
  assert.equal(ambiguous.categoryCounts.newAssignments + ambiguous.categoryCounts.removedAssignments, 3);
});

test("a combined service date change keeps one occurrence when group lineage is unique", () => {
  const combined = (date, startsAt) => occurrence(`group:rehearsal:${date}`, "service-a", {
    logicalOccurrenceId: `group:rehearsal@${date}`,
    groupId: "rehearsal",
    serviceIds: ["service-a", "service-b"],
    serviceDate: date,
    startsAt,
  });
  const before = schedule({
    occurrences: [combined("2026-12-13", "2026-12-13T15:00:00.000Z")],
    assignments: { "group:rehearsal:2026-12-13": { "camera::0": { primaryMemberId: "member-a" } } },
  });
  const baseline = baselineFor(before);
  const after = schedule({
    occurrences: [combined("2026-12-20", "2026-12-20T15:00:00.000Z")],
    assignments: { "group:rehearsal:2026-12-20": { "camera::0": { primaryMemberId: "member-a" } } },
  });
  const result = diff(baseline, after);
  assert.equal(result.changeCount, 1);
  assert.equal(result.changes[0].category, "service_details_changed");
  assert.deepEqual(result.changes[0].beforeOccurrence.serviceIds, ["service-a", "service-b"]);
  assert.deepEqual(result.changes[0].fieldsChanged, ["serviceDate", "startsAt"]);

  const repeatedBefore = schedule({
    occurrences: [
      combined("2026-12-13", "2026-12-13T15:00:00.000Z"),
      combined("2026-12-20", "2026-12-20T15:00:00.000Z"),
    ],
    assignments: {
      "group:rehearsal:2026-12-13": { "camera::0": { primaryMemberId: "member-a" } },
      "group:rehearsal:2026-12-20": { "camera::0": { primaryMemberId: "member-b" } },
    },
  });
  const repeatedBaseline = baselineFor(repeatedBefore);
  const oneAfter = schedule({
    occurrences: [combined("2026-12-27", "2026-12-27T15:00:00.000Z")],
    assignments: { "group:rehearsal:2026-12-27": { "camera::0": { primaryMemberId: "member-a" } } },
  });
  const ambiguous = diff(repeatedBaseline, oneAfter);
  assert.equal(ambiguous.categoryCounts.serviceChanges, 0);
  assert.equal(ambiguous.categoryCounts.removedAssignments + ambiguous.categoryCounts.newAssignments, 3);
});

test("service time and date reversals plus non-material metadata changes resolve", () => {
  const baseline = baselineFor();
  const changed = schedule({
    occurrences: [occurrence("service-a@2026-12-13", "service-a", {
      startsAt: "2026-12-13T14:30:00.000Z",
      serviceDate: "2026-12-13",
    })],
  });
  assert.deepEqual(diff(baseline, changed).changes.map((row) => row.category), ["service_details_changed"]);
  const returned = schedule({
    description: "Internal planning note",
    updatedAt: "2026-12-04T12:00:00.000Z",
    responses: { "service-a@2026-12-13": { "camera::0": { response: "declined" } } },
  });
  assert.equal(diff(baseline, returned).changeCount, 0);
});

test("combined services remain one occurrence and assignment", () => {
  const combined = schedule({
    occurrences: [{
      occurrenceId: "group:worship@2026-12-13",
      logicalOccurrenceId: "group:worship@2026-12-13",
      serviceId: "service-a",
      serviceIds: ["service-a", "service-b"],
      groupId: "worship",
      name: "Worship & Study",
      startsAt: "2026-12-13T15:00:00.000Z",
      serviceDate: "2026-12-13",
    }],
    assignments: { "group:worship@2026-12-13": { "camera::0": { primaryMemberId: "member-a" } } },
    primaryAssignmentCreatedAt: { "group:worship@2026-12-13": { "camera::0": "2026-12-01T11:00:00.000Z" } },
  });
  assert.equal(diff(baselineFor(combined), combined).changeCount, 0);
  assert.equal(baselineFor(combined).occurrences.length, 1);
  assert.deepEqual(baselineFor(combined).occurrences[0].serviceIds, ["service-a", "service-b"]);
});

test("position name changes are material when both boundary labels are known", () => {
  const baseline = baselineFor();
  const result = diff(baseline, schedule(), { camera: "Camera 2" });
  assert.equal(result.changeCount, 1);
  assert.equal(result.changes[0].category, "position_name_changed");
  assert.equal(result.changes[0].before.positionName, "Camera 1");
  assert.equal(result.changes[0].after.positionName, "Camera 2");
});

test("stable change identity stays fixed while exact content fingerprints distinguish reviewed names", () => {
  const baseline = baselineFor();
  const cameraTwo = diff(baseline, schedule(), { camera: "Camera 2" }).changes[0];
  const stageCamera = diff(baseline, schedule(), { camera: "Stage Camera" }).changes[0];
  assert.equal(cameraTwo.changeId, stageCamera.changeId);
  assert.notEqual(cameraTwo.changeFingerprint, stageCamera.changeFingerprint);
});

test("content fingerprints use canonical ordering and property order", () => {
  const first = {
    category: "service_details_changed",
    occurrenceIdentity: "group:worship@2026-12-13",
    affectedMemberIds: ["member-b", "member-a"],
    fieldsChanged: ["serviceIdentity", "startsAt"],
    beforeOccurrence: { serviceIds: ["service-b", "service-a"], name: "Gathering", startsAt: "11:00" },
    afterOccurrence: { name: "Gathering", startsAt: "10:30", serviceIds: ["service-a", "service-b"] },
    beforeAssignments: [{ memberId: "member-b", cellKey: "camera::0", positionId: "camera" },
      { memberId: "member-a", cellKey: "audio::0", positionId: "audio" }],
    afterAssignments: [{ memberId: "member-a", positionId: "audio", cellKey: "audio::0" },
      { positionId: "camera", cellKey: "camera::0", memberId: "member-b" }],
  };
  const second = {
    ...first,
    affectedMemberIds: ["member-a", "member-b"],
    fieldsChanged: ["startsAt", "serviceIdentity"],
    beforeOccurrence: { startsAt: "11:00", name: "Gathering", serviceIds: ["service-a", "service-b"] },
    afterOccurrence: { serviceIds: ["service-b", "service-a"], startsAt: "10:30", name: "Gathering" },
    beforeAssignments: [...first.beforeAssignments].reverse(),
    afterAssignments: [...first.afterAssignments].reverse(),
  };
  assert.equal(teamScheduleChangeContentFingerprint(first), teamScheduleChangeContentFingerprint(second));
});

test("oversized schedules retain a publication baseline marked unavailable without truncation", () => {
  const assignments = { "service-a@2026-12-13": {} };
  for (let index = 0; index <= MAX_TRACKED_SCHEDULE_ASSIGNMENT_CELLS; index += 1) {
    assignments["service-a@2026-12-13"][`camera::${index}`] = { primaryMemberId: `member-${index}` };
  }
  const largeSchedule = schedule({ assignments });
  const baseline = baselineFor(largeSchedule);
  assert.equal(baseline.trackingAvailable, false);
  assert.equal(baseline.assignmentCellCount, MAX_TRACKED_SCHEDULE_ASSIGNMENT_CELLS + 1);
  assert.deepEqual(baseline.assignmentSlots, []);
  const result = diff(baseline, largeSchedule);
  assert.equal(result.trackingAvailable, false);
  assert.equal(result.trackingUnavailableReason, "assignment_cell_limit_exceeded");
});
