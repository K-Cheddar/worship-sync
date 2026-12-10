import test from "node:test";
import assert from "node:assert/strict";
import { createTeamScheduleChangeBaseline, diffTeamScheduleChangeBaseline } from "./teamScheduleChangeTracking.js";
import { createScheduleCommunicationContentSnapshot } from "./scheduleCommunicatedState.js";
import { createScheduleChangeReviewToken, reconcileScheduleCommunicationProposals, renderScheduleChangePreview,
  SCHEDULE_CHANGE_DURABLE_DOCUMENT_MAX_BYTES, scheduleChangeDurableDocumentFitsLimit,
  scheduleChangeDurableDocumentSizeBytes, verifyScheduleChangeReviewToken } from "./scheduleChangeCommunicationReview.js";

const occurrence = (changes = {}) => ({
  occurrenceId: "service-a@2026-12-13",
  logicalOccurrenceId: "service-a@2026-12-13",
  serviceId: "service-a",
  serviceIds: ["service-a"],
  groupId: "",
  name: "Sunday Service",
  serviceDate: "2026-12-13",
  startsAt: "2026-12-13T16:00:00.000Z",
  ...changes,
});

const schedule = ({ slots = [], occurrenceRow = occurrence(), updatedAt = "2026-12-07T12:00:00.000Z" } = {}) => {
  const assignments = {};
  const primaryAssignmentCreatedAt = {};
  for (const slot of slots) {
    assignments[slot.occurrenceId || occurrenceRow.occurrenceId] ||= {};
    assignments[slot.occurrenceId || occurrenceRow.occurrenceId][slot.cellKey] = { primaryMemberId: slot.memberId };
    primaryAssignmentCreatedAt[slot.occurrenceId || occurrenceRow.occurrenceId] ||= {};
    primaryAssignmentCreatedAt[slot.occurrenceId || occurrenceRow.occurrenceId][slot.cellKey] = slot.assignmentCreatedAt || `2026-12-01T${String((slot.cellKey.charCodeAt(0) % 10) + 10).padStart(2, "0")}:00:00.000Z`;
  }
  return {
    churchId: "church-a",
    teamId: "team-a",
    scheduleId: "schedule-a",
    updatedAt,
    occurrences: [occurrenceRow],
    assignments,
    primaryAssignmentCreatedAt,
  };
};

test("schedule change Firestore payload checks use UTF-8 byte size and leave document headroom", () => {
  assert.equal(scheduleChangeDurableDocumentSizeBytes({ message: "é" }), Buffer.byteLength("{\"message\":\"é\"}", "utf8"));
  assert.equal(SCHEDULE_CHANGE_DURABLE_DOCUMENT_MAX_BYTES, 700 * 1024);
  assert.equal(scheduleChangeDurableDocumentFitsLimit({ payload: "x".repeat(700 * 1024 - 20) }), true);
  assert.equal(scheduleChangeDurableDocumentFitsLimit({ payload: "x".repeat(700 * 1024 + 20) }), false);
});

const threeSabbathSchedule = ({ removedFirst = false, changedSecond = false } = {}) => {
  const occurrences = [1, 2, 3].map((index) => ({
    occurrenceId: `sabbath-${index}`,
    logicalOccurrenceId: `sabbath-lineage-${index}`,
    serviceId: "weekly-service",
    serviceIds: ["weekly-service"],
    name: "Sabbath Service",
    serviceDate: `2026-12-${String(6 + 7 * (index - 1)).padStart(2, "0")}`,
    startsAt: `2026-12-${String(6 + 7 * (index - 1)).padStart(2, "0")}T15:00:00.000Z`,
    ...(index === 2 && changedSecond ? { startsAt: "2026-12-13T16:00:00.000Z" } : {}),
  }));
  const assignments = {};
  const primaryAssignmentCreatedAt = {};
  occurrences.forEach((row, index) => {
    if (index === 0 && removedFirst) return;
    assignments[row.occurrenceId] = { "camera::0": { primaryMemberId: "james" } };
    primaryAssignmentCreatedAt[row.occurrenceId] = { "camera::0": `2026-12-01T1${index}:00:00.000Z` };
  });
  return { churchId: "church-a", teamId: "team-a", scheduleId: "weekly-schedule", updatedAt: "2026-12-07T12:00:00.000Z",
    occurrences, assignments, primaryAssignmentCreatedAt };
};

const cell = (memberId, cellKey = "camera::0", extra = {}) => ({
  memberId,
  occurrenceId: "service-a@2026-12-13",
  logicalOccurrenceId: "service-a@2026-12-13",
  cellKey,
  positionId: cellKey.split("::")[0],
  positionName: ({ camera: "Camera 1", audio: "Audio", presentation: "Presentation" })[cellKey.split("::")[0]] || "Role",
  assignmentCreatedAt: "2026-12-01T11:00:00.000Z",
  ...extra,
});

const makeBaseline = (value) => createTeamScheduleChangeBaseline({ schedule: value,
  positionNames: { camera: "Camera 1", audio: "Audio", presentation: "Presentation" } });
const currentAssignments = (value) => createTeamScheduleChangeBaseline({ schedule: value,
  positionNames: { camera: "Camera 1", audio: "Audio", presentation: "Presentation" } }).assignmentSlots;
const changesFor = (baseline, value) => diffTeamScheduleChangeBaseline({ baseline, schedule: value,
  positionNames: { camera: "Camera 1", audio: "Audio", presentation: "Presentation" } }).changes;
const accepted = (assignment, { channel = "email", purpose = "schedule_initial_notification", acceptedAt = "2026-12-07T11:00:00.000Z",
  dispatchedAt } = {}) => {
  const snapshot = createScheduleCommunicationContentSnapshot({
    recipientId: assignment.memberId,
    channel,
    purpose,
    templateVersion: "initial-v1",
    messageFingerprint: `fingerprint-${acceptedAt}`,
    assignments: [assignment],
  });
  return { recipientId: assignment.memberId, channel, purpose, state: "provider_accepted", acceptedAt,
    ...(dispatchedAt ? { dispatchedAt } : {}),
    assignment: snapshot.assignments[0] };
};

test("an assignment added and removed before communication creates no proposal", () => {
  const published = schedule();
  const baseline = makeBaseline(published);
  const changedThenRemoved = schedule();
  const result = reconcileScheduleCommunicationProposals({
    changes: changesFor(baseline, changedThenRemoved),
    currentAssignments: currentAssignments(changedThenRemoved),
  });
  assert.deepEqual(result.proposals, []);
  assert.deepEqual(result.blocked, []);
});

test("a communicated assignment removed later remains reviewable even when publication diff is net zero", () => {
  const published = schedule();
  const baseline = makeBaseline(published);
  const added = schedule({ slots: [cell("member-a")] });
  const communicated = accepted(currentAssignments(added)[0]);
  const restoredToPublished = schedule();
  const result = reconcileScheduleCommunicationProposals({
    changes: changesFor(baseline, restoredToPublished),
    currentAssignments: currentAssignments(restoredToPublished),
    acceptedCommunications: [communicated],
  });
  assert.equal(result.proposals.length, 1);
  assert.equal(result.proposals[0].memberId, "member-a");
  assert.equal(result.proposals[0].items[0].kind, "assignment_removal");
  assert.equal(result.proposals[0].items[0].previousContentKnown, true);
});

test("multiple historical removals preserve independent identity, verified wording, and signed content scope", () => {
  const published = threeSabbathSchedule();
  const baseline = makeBaseline(published);
  const assignments = currentAssignments(published);
  const result = reconcileScheduleCommunicationProposals({
    changes: [], currentAssignments: [], historicalAssignments: assignments,
    acceptedCommunications: assignments.slice(0, 2).map((assignment) => accepted(assignment)),
  });
  const items = result.proposals[0].items;
  assert.equal(items.length, 2);
  assert.notEqual(items[0].differenceId, items[1].differenceId);
  assert.notEqual(items[0].contentFingerprint, items[1].contentFingerprint);
  assert.ok(items.every((item) => item.historicalAssignmentScope[0].recipientId === "james"));
  assert.ok(items.every((item) => item.historicalAssignmentScope[0].assignmentGeneration));
  assert.ok(items.every((item) => item.previousContentKnown));
  assert.equal(baseline.assignmentSlots.length, 3);

  const unknown = reconcileScheduleCommunicationProposals({
    changes: [], currentAssignments: [], historicalAssignments: assignments,
    legacyCoverage: assignments.slice(0, 2).map((assignment) => ({ recipientId: assignment.memberId,
      channel: "email", occurrenceId: assignment.occurrenceId, logicalOccurrenceId: assignment.logicalOccurrenceId,
      cellKey: assignment.cellKey, assignmentGeneration: assignment.assignmentGeneration })),
  });
  const unknownItems = unknown.proposals[0].items;
  assert.equal(unknownItems.length, 2);
  assert.ok(unknownItems.every((item) => !item.previousContentKnown));
  const previews = unknownItems.map((item) => renderScheduleChangePreview({ channel: "sms", model: {
    churchName: "WorshipSync", teamName: "Media", items: [item],
  } }).body);
  assert.match(previews[0], /Sabbath Service/);
  assert.match(previews[0], /Camera 1/);
  assert.match(previews[0], /Earlier message details are unavailable/);
  assert.notEqual(previews[0], previews[1], "each removed occurrence remains identifiable");
});

test("uncertain added assignment removed back to baseline remains visible but never becomes a new initial send", () => {
  const published = schedule();
  const baseline = makeBaseline(published);
  const added = schedule({ slots: [cell("member-a")] });
  const addedAssignment = currentAssignments(added)[0];
  const result = reconcileScheduleCommunicationProposals({
    changes: changesFor(baseline, published), currentAssignments: [], historicalAssignments: baseline.assignmentSlots,
    pendingCommunications: [{ memberId: "member-a", channel: "email", state: "uncertain", source: "notification_intent",
      assignmentCoverage: [{ occurrenceId: addedAssignment.occurrenceId,
        logicalOccurrenceId: addedAssignment.logicalOccurrenceId, cellKey: addedAssignment.cellKey,
        assignmentGeneration: addedAssignment.assignmentGeneration }] }],
  });
  assert.equal(result.proposals.length, 0);
  assert.equal(result.blocked.length, 1);
  assert.equal(result.blocked[0].state, "uncertain");
  assert.equal(result.blocked[0].items[0].kind, "assignment_removal");
  assert.equal(result.blocked[0].items[0].historicalAssignmentScope[0].assignmentGeneration,
    addedAssignment.assignmentGeneration);
});

test("historical removal without a safe occurrence identity requires investigation", () => {
  const result = reconcileScheduleCommunicationProposals({ currentAssignments: [], pendingCommunications: [{
    memberId: "member-a", channel: "email", state: "uncertain", assignmentCoverage: [{
      occurrenceId: "", logicalOccurrenceId: "", cellKey: "camera::0", assignmentGeneration: "gen-a",
    }],
  }] });
  assert.equal(result.proposals.length, 0);
  assert.equal(result.blocked[0].state, "investigation_required");
  assert.equal(result.blocked[0].items[0].requiresInvestigation, true);
});

test("a later initial email containing the current service time addresses the time change", () => {
  const published = schedule({ slots: [cell("member-a")] });
  const baseline = makeBaseline(published);
  const moved = schedule({ slots: [cell("member-a")], occurrenceRow: occurrence({ startsAt: "2026-12-13T15:30:00.000Z" }) });
  const current = currentAssignments(moved)[0];
  const result = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, moved),
    currentAssignments: [current], acceptedCommunications: [accepted(current)] });
  assert.deepEqual(result.proposals, []);
  assert.equal(result.addressed.length, 1);
});

test("an accepted replacement invitation addresses its exact responsibility without becoming initial-send coverage", () => {
  const published = schedule();
  const baseline = makeBaseline(published);
  const assigned = schedule({ slots: [cell("replacement-volunteer")] });
  const current = currentAssignments(assigned)[0];
  const invitation = { ...accepted(current, { purpose: "replacement_request" }), invitationAccepted: true };
  const exact = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, assigned),
    currentAssignments: [current], acceptedCommunications: [invitation] });
  assert.deepEqual(exact.proposals, []);
  assert.equal(exact.addressed[0].assignments[0].invitationAccepted, true);
  assert.equal(invitation.purpose, "replacement_request");

  const historical = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, assigned),
    currentAssignments: [current], legacyCoverage: [{ recipientId: "replacement-volunteer", channel: "email",
      purpose: "replacement_request", logicalOccurrenceId: current.logicalOccurrenceId,
      occurrenceId: current.occurrenceId, cellKey: current.cellKey,
      assignmentGeneration: current.assignmentGeneration }] });
  assert.equal(historical.proposals[0].items[0].kind, "assignment_update",
    "historical invitation acceptance prevents a duplicate initial assignment recommendation");
  assert.equal(historical.proposals[0].items[0].evidenceState, "assignment_coverage_content_unknown");
  assert.deepEqual(historical.proposals[0].items[0].previousAssignments, [],
    "unknown historical invitation content does not invent a previous time or position");
});

test("an accepted intermediate service time followed by a reversion creates a new update", () => {
  const original = schedule({ slots: [cell("member-a")] });
  const baseline = makeBaseline(original);
  const intermediate = schedule({ slots: [cell("member-a")], occurrenceRow: occurrence({ startsAt: "2026-12-13T15:30:00.000Z" }) });
  const acceptedIntermediate = accepted(currentAssignments(intermediate)[0]);
  const returned = schedule({ slots: [cell("member-a")] });
  const result = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, returned),
    currentAssignments: currentAssignments(returned), acceptedCommunications: [acceptedIntermediate] });
  assert.equal(result.proposals.length, 1);
  assert.equal(result.proposals[0].items[0].kind, "assignment_update");
  assert.equal(result.proposals[0].items[0].previousContentKnown, true);
  assert.equal(result.proposals[0].items[0].previousAssignments[0].startsAt, "2026-12-13T15:30:00.000Z");
});

test("repeated position changes consolidate into one proposal from the last communicated role", () => {
  const published = schedule({ slots: [cell("member-a")] });
  const baseline = makeBaseline(published);
  const firstMove = schedule({ slots: [cell("member-a", "audio::0")] });
  const previouslyCommunicated = accepted(currentAssignments(firstMove)[0]);
  const final = schedule({ slots: [cell("member-a", "presentation::0")] });
  const result = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, final),
    currentAssignments: currentAssignments(final), acceptedCommunications: [previouslyCommunicated] });
  assert.equal(result.proposals.length, 1);
  assert.equal(result.proposals[0].items.length, 1);
  assert.equal(result.proposals[0].items[0].previousAssignments[0].positionName, "Audio");
  assert.equal(result.proposals[0].items[0].currentAssignments[0].positionName, "Presentation");
});

test("partial communication stays assignment-specific and one current channel addresses the update", () => {
  const published = schedule({ slots: [cell("member-a", "camera::0"), cell("member-a", "audio::0"), cell("member-a", "presentation::0")] });
  const baseline = makeBaseline(published);
  const moved = schedule({ slots: published.assignments["service-a@2026-12-13"]
    ? [cell("member-a", "camera::0"), cell("member-a", "audio::0"), cell("member-a", "presentation::0")]
    : [], occurrenceRow: occurrence({ startsAt: "2026-12-13T15:30:00.000Z" }) });
  const slots = currentAssignments(moved);
  const result = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, moved),
    currentAssignments: slots, acceptedCommunications: [
      accepted(slots[0], { channel: "email" }),
      accepted(slots[1], { channel: "sms", acceptedAt: "2026-12-07T11:30:00.000Z" }),
      accepted(cell("member-a", "camera::0", { startsAt: "2026-12-13T16:00:00.000Z" }), { channel: "sms", acceptedAt: "2026-12-07T10:00:00.000Z" }),
    ] });
  assert.equal(result.proposals.length, 1);
  assert.equal(result.proposals[0].items.length, 1);
  assert.equal(result.proposals[0].items[0].currentAssignments[0].cellKey, "presentation::0");
});

test("a re-assigned volunteer receives an initial proposal while a remaining volunteer gets only the service update", () => {
  const published = schedule({ slots: [cell("james"), cell("sam", "audio::0")] });
  const baseline = makeBaseline(published);
  const moved = schedule({ slots: [cell("sarah"), cell("sam", "audio::0")],
    occurrenceRow: occurrence({ startsAt: "2026-12-13T15:30:00.000Z" }) });
  const current = currentAssignments(moved);
  const result = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, moved),
    currentAssignments: current,
    acceptedCommunications: [accepted(current.find((row) => row.memberId === "sam"))] });
  const sarah = result.proposals.find((row) => row.memberId === "sarah");
  assert.equal(sarah.items[0].kind, "initial_assignment");
  assert.deepEqual(sarah.items[0].previousAssignments, []);
  assert.equal(result.proposals.some((row) => row.memberId === "james"), false);
  assert.equal(result.proposals.some((row) => row.memberId === "sam"), false);
  assert.equal(result.addressed.some((row) => row.memberId === "sam"), true);
});

test("unknown historical coverage is retained as unknown and incomplete history yields no actionable proposals", () => {
  const published = schedule({ slots: [cell("member-a")] });
  const baseline = makeBaseline(published);
  const moved = schedule({ slots: [cell("member-a")], occurrenceRow: occurrence({ startsAt: "2026-12-13T15:30:00.000Z" }) });
  const changes = changesFor(baseline, moved);
  const legacy = reconcileScheduleCommunicationProposals({ changes, currentAssignments: currentAssignments(moved),
    legacyCoverage: [{ recipientId: "member-a", logicalOccurrenceId: "service-a@2026-12-13", cellKey: "camera::0",
      assignmentGeneration: currentAssignments(moved)[0].assignmentGeneration }] });
  assert.equal(legacy.proposals[0].evidenceState, "assignment_coverage_content_unknown");
  const incomplete = reconcileScheduleCommunicationProposals({ changes, currentAssignments: currentAssignments(moved),
    acceptedCommunications: [accepted(currentAssignments(moved)[0])], historyComplete: false });
  assert.equal(incomplete.historyComplete, false);
  assert.deepEqual(incomplete.proposals, []);
});

test("an uncertain outcome for the same generation blocks review, but an obsolete generation does not", () => {
  const published = schedule({ slots: [cell("member-a")] });
  const baseline = makeBaseline(published);
  const changed = schedule({ slots: [cell("member-a", "presentation::0")] });
  const current = currentAssignments(changed);
  const slot = current[0];
  const pending = { memberId: "member-a", channel: "email", state: "uncertain",
    assignmentCoverage: [{ occurrenceId: slot.occurrenceId, logicalOccurrenceId: slot.logicalOccurrenceId,
      cellKey: slot.cellKey, assignmentGeneration: slot.assignmentGeneration }] };
  const blocked = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, changed),
    currentAssignments: current, pendingCommunications: [pending] });
  assert.equal(blocked.blocked[0].state, "uncertain");
  const obsolete = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, changed),
    currentAssignments: current, pendingCommunications: [{ ...pending,
      assignmentCoverage: [{ ...pending.assignmentCoverage[0], assignmentGeneration: "older-generation" }] }] });
  assert.equal(obsolete.blocked.length, 0);
  assert.equal(obsolete.proposals.length, 1);
});

test("an accepted removal suppresses a repeated removal but does not cover a restored generation", () => {
  const original = schedule({ slots: [cell("member-a")] });
  const baseline = makeBaseline(original);
  const removedAssignment = { ...currentAssignments(original)[0], assignmentStatus: "removed" };
  const removalReceipt = accepted(removedAssignment, { purpose: "schedule_change_assignment_removal" });
  const absent = schedule();
  const afterRemoval = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, absent),
    currentAssignments: [], acceptedCommunications: [removalReceipt] });
  assert.deepEqual(afterRemoval.proposals, []);
  assert.equal(afterRemoval.addressed.length, 1);

  const restored = schedule({ slots: [cell("member-a", "camera::0", { assignmentCreatedAt: "2026-12-07T13:00:00.000Z" })] });
  const afterRestore = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, restored),
    currentAssignments: currentAssignments(restored), acceptedCommunications: [removalReceipt] });
  assert.equal(afterRestore.proposals.length, 1);
  assert.equal(afterRestore.proposals[0].items[0].kind, "initial_assignment");
});

test("restoring identical responsibility under a new generation remains known without transferring coverage", () => {
  const original = schedule({ slots: [cell("member-a")] });
  const acceptedOriginal = accepted(currentAssignments(original)[0]);
  const restored = schedule({ slots: [cell("member-a", "camera::0", { assignmentCreatedAt: "2026-12-07T13:00:00.000Z" })] });
  const restoredAssignment = currentAssignments(restored)[0];
  assert.notEqual(restoredAssignment.assignmentGeneration, acceptedOriginal.assignment.assignmentGeneration);
  const result = reconcileScheduleCommunicationProposals({ currentAssignments: [restoredAssignment],
    acceptedCommunications: [acceptedOriginal] });
  assert.deepEqual(result.proposals, []);
  assert.equal(result.addressed[0].assignments[0].assignment.assignmentGeneration,
    restoredAssignment.assignmentGeneration);
  assert.equal(acceptedOriginal.assignment.assignmentGeneration === restoredAssignment.assignmentGeneration, false,
    "reconciliation does not mutate or copy generation-specific accepted evidence");
});

test("three recurring Sabbath assignments reconcile removal, one service change, and an unchanged service independently", () => {
  const published = threeSabbathSchedule();
  const baseline = makeBaseline(published);
  const publishedRows = currentAssignments(published);
  const changed = threeSabbathSchedule({ removedFirst: true, changedSecond: true });
  const current = currentAssignments(changed);
  const result = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, changed),
    currentAssignments: current, acceptedCommunications: publishedRows.map((row, index) => accepted(row,
      { dispatchedAt: `2026-12-01T1${index}:00:00.000Z` })) });

  const proposal = result.proposals.find((row) => row.memberId === "james");
  assert.equal(proposal.items.length, 2);
  assert.deepEqual(proposal.items.map((item) => item.kind).sort(), ["assignment_removal", "service_update"]);
  assert.equal(proposal.items.find((item) => item.kind === "assignment_removal").previousAssignments[0].logicalOccurrenceId,
    "sabbath-lineage-1");
  assert.equal(proposal.items.find((item) => item.kind === "service_update").currentAssignments[0].logicalOccurrenceId,
    "sabbath-lineage-2");
  assert.ok(proposal.addressedChannels.includes("email"));
  assert.equal(proposal.items.some((item) => item.currentAssignments.some((row) =>
    row.logicalOccurrenceId === "sabbath-lineage-3")), false,
  "the unchanged third service is addressed without becoming an actionable item");

  const unrelatedOnly = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, changed),
    currentAssignments: current, acceptedCommunications: [accepted(publishedRows[2])] });
  assert.ok(unrelatedOnly.proposals.find((row) => row.memberId === "james")?.items.some((item) =>
    item.kind === "service_update" && item.currentAssignments[0].logicalOccurrenceId === "sabbath-lineage-2"),
  "acceptance for the third service cannot cover the second service");

  const pendingFirst = { memberId: "james", channel: "email", state: "uncertain", assignmentCoverage: [{
    occurrenceId: publishedRows[0].occurrenceId, logicalOccurrenceId: publishedRows[0].logicalOccurrenceId,
    cellKey: publishedRows[0].cellKey, assignmentGeneration: publishedRows[0].assignmentGeneration,
  }] };
  const scopedPending = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, changed),
    currentAssignments: current, acceptedCommunications: publishedRows.map((row) => accepted(row)),
    pendingCommunications: [pendingFirst] });
  assert.equal(scopedPending.blocked[0].items[0].kind, "assignment_removal");
  assert.ok(scopedPending.proposals[0].items.some((item) => item.kind === "service_update" &&
    item.currentAssignments[0].logicalOccurrenceId === "sabbath-lineage-2"),
  "uncertainty for the removed first service does not block the changed second service");
});

test("legacy coverage plus pending work blocks, while exact accepted content remains addressed", () => {
  const published = schedule({ slots: [cell("member-a")] });
  const baseline = makeBaseline(published);
  const moved = schedule({ slots: [cell("member-a")], occurrenceRow: occurrence({ startsAt: "2026-12-13T15:30:00.000Z" }) });
  const current = currentAssignments(moved)[0];
  const legacyCoverage = [{ recipientId: "member-a", channel: "email", logicalOccurrenceId: current.logicalOccurrenceId,
    occurrenceId: current.occurrenceId, cellKey: current.cellKey, assignmentGeneration: current.assignmentGeneration }];
  const pending = [{ memberId: "member-a", channel: "email", state: "retry_pending", assignmentCoverage: [{
    occurrenceId: current.occurrenceId, logicalOccurrenceId: current.logicalOccurrenceId,
    cellKey: current.cellKey, assignmentGeneration: current.assignmentGeneration,
  }] }];
  const blocked = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, moved), currentAssignments: [current],
    legacyCoverage, pendingCommunications: pending });
  assert.equal(blocked.blocked.length, 1);
  assert.equal(blocked.proposals.length, 0);

  const acceptedCurrent = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, moved),
    currentAssignments: [current], acceptedCommunications: [accepted(current)], legacyCoverage, pendingCommunications: pending });
  assert.equal(acceptedCurrent.proposals.length, 0);
  assert.equal(acceptedCurrent.blocked.length, 0, "accepted current content resolves an obsolete retry state");
  assert.equal(acceptedCurrent.addressed[0].assignments[0].evidenceState, "exact_content_known");
});

test("legacy and uncertain removal history stay reviewable without inventing old content", () => {
  const published = schedule({ slots: [cell("member-a")] });
  const old = currentAssignments(published)[0];
  const exactLegacy = [{ recipientId: "member-a", channel: "email", occurrenceId: old.occurrenceId,
    logicalOccurrenceId: old.logicalOccurrenceId, cellKey: old.cellKey, assignmentGeneration: old.assignmentGeneration }];
  const noCurrentFacts = reconcileScheduleCommunicationProposals({ currentAssignments: [], legacyCoverage: exactLegacy });
  assert.equal(noCurrentFacts.proposals[0].items[0].kind, "assignment_removal");
  assert.equal(noCurrentFacts.proposals[0].items[0].previousAssignments[0].cellKey, "camera::0");
  assert.equal(noCurrentFacts.proposals[0].items[0].previousContentKnown, false);
  assert.equal(noCurrentFacts.proposals[0].items[0].evidenceState, "assignment_coverage_content_unknown");

  const baseline = makeBaseline(published);
  const removed = schedule();
  const pending = [{ memberId: "member-a", channel: "email", state: "uncertain", assignmentCoverage: [{
    occurrenceId: old.occurrenceId, logicalOccurrenceId: old.logicalOccurrenceId,
    cellKey: old.cellKey, assignmentGeneration: old.assignmentGeneration,
  }] }];
  const blocked = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, removed), currentAssignments: [],
    historicalAssignments: baseline.assignmentSlots, pendingCommunications: pending });
  assert.equal(blocked.proposals.length, 0);
  assert.equal(blocked.blocked[0].state, "uncertain");
  assert.equal(blocked.blocked[0].items[0].kind, "assignment_removal");
  assert.equal(blocked.blocked[0].items[0].previousAssignments[0].cellKey, "camera::0");
  assert.equal(blocked.blocked[0].items[0].previousContentKnown, false);

  const superseded = reconcileScheduleCommunicationProposals({ currentAssignments: [],
    acceptedCommunications: [
      accepted(old, { channel: "email", dispatchedAt: "2026-12-07T10:00:00.000Z" }),
      accepted({ ...old, assignmentStatus: "removed" }, { purpose: "schedule_change_assignment_removal",
        channel: "sms", dispatchedAt: "2026-12-07T11:00:00.000Z" }),
    ] });
  assert.equal(superseded.proposals.length, 0);
  assert.equal(superseded.addressed.length, 1, "accepted removal suppresses older assignment evidence across channels");
});

test("a later cross-channel removal supersedes late older assignment acceptance across generations", () => {
  const original = schedule({ slots: [cell("member-a")] });
  const baseline = makeBaseline(original);
  const old = currentAssignments(original)[0];
  const removed = accepted({ ...old, assignmentStatus: "removed" }, {
    purpose: "schedule_change_assignment_removal", channel: "sms", dispatchedAt: "2026-12-07T11:00:00.000Z",
  });
  const restored = schedule({ slots: [cell("member-a", "camera::0", {
    assignmentCreatedAt: "2026-12-07T13:00:00.000Z",
  })] });
  const restoredAssignment = currentAssignments(restored)[0];
  const staleEmail = accepted(old, { channel: "email", dispatchedAt: "2026-12-07T10:00:00.000Z" });

  const needsNewMessage = reconcileScheduleCommunicationProposals({
    changes: changesFor(baseline, restored), currentAssignments: [restoredAssignment],
    acceptedCommunications: [staleEmail, removed],
  });
  assert.equal(needsNewMessage.proposals.length, 1);
  assert.equal(needsNewMessage.proposals[0].items[0].kind, "initial_assignment");

  const acceptedRestore = accepted(restoredAssignment, {
    purpose: "schedule_initial_notification", channel: "email", dispatchedAt: "2026-12-07T12:00:00.000Z",
  });
  const currentIsCommunicated = reconcileScheduleCommunicationProposals({
    changes: changesFor(baseline, restored), currentAssignments: [restoredAssignment],
    acceptedCommunications: [staleEmail, removed, acceptedRestore],
  });
  assert.equal(currentIsCommunicated.proposals.length, 0);
  assert.equal(currentIsCommunicated.addressed.length, 1);
});

test("conflicting accepted assignment and removal without dispatch order stays uncertain", () => {
  const published = schedule({ slots: [cell("member-a")] });
  const old = currentAssignments(published)[0];
  const result = reconcileScheduleCommunicationProposals({ currentAssignments: [], acceptedCommunications: [
    accepted(old, { channel: "email" }),
    accepted({ ...old, assignmentStatus: "removed" }, { purpose: "schedule_change_assignment_removal", channel: "sms" }),
  ] });
  assert.equal(result.proposals.length, 0);
  assert.equal(result.blocked.length, 1);
  assert.equal(result.blocked[0].state, "uncertain");
});

test("conflicting accepted content without a reliable dispatch order becomes scoped uncertainty", () => {
  const published = schedule({ slots: [cell("member-a")] });
  const baseline = makeBaseline(published);
  const moved = schedule({ slots: [cell("member-a")], occurrenceRow: occurrence({ startsAt: "2026-12-13T15:30:00.000Z" }) });
  const current = currentAssignments(moved)[0];
  const original = currentAssignments(published)[0];
  const first = accepted({ ...original, startsAt: "2026-12-13T16:00:00.000Z" });
  const second = accepted({ ...original, startsAt: "2026-12-13T15:30:00.000Z" });
  const result = reconcileScheduleCommunicationProposals({ changes: changesFor(baseline, moved),
    currentAssignments: [current], acceptedCommunications: [first, second] });
  assert.equal(result.proposals.length, 0);
  assert.equal(result.blocked[0].state, "uncertain");
  assert.equal(result.blocked[0].items[0].currentAssignments[0].startsAt, current.startsAt);
});

test("email and text previews use one content model and never invent old information or a live response URL", () => {
  const model = { churchName: "WorshipSync", teamName: "Production", recipientName: "James",
    items: [{ kind: "assignment_update", previousContentKnown: true,
      previousAssignments: [{ ...cell("member-a"), startsAt: "2026-12-13T16:00:00.000Z" }],
      currentAssignments: [{ ...cell("member-a", "presentation::0"), startsAt: "2026-12-13T15:30:00.000Z" }] }] };
  const email = renderScheduleChangePreview({ channel: "email", model, timeZone: "America/New_York" });
  assert.match(email.body, /Previously|Updated:/);
  assert.match(email.body, /Camera 1/);
  assert.match(email.body, /Presentation/);
  assert.match(email.body, /\[schedule link\]/);
  assert.doesNotMatch(email.body, /[?&]token=|personal-accept-token/);

  const unknown = renderScheduleChangePreview({ channel: "email", model: { ...model, items: [{
    kind: "assignment_update", previousContentKnown: false, previousAssignments: [], currentAssignments: [cell("member-a")],
  }] } });
  assert.doesNotMatch(unknown.body, /Previously:/);
  assert.match(unknown.body, /Current schedule:/);

  const removal = renderScheduleChangePreview({ channel: "sms", model: { ...model, items: [{
    kind: "assignment_removal", previousContentKnown: true, previousAssignments: [cell("member-a")], currentAssignments: [],
  }] } });
  assert.match(removal.body, /assignment was removed/);
  assert.match(removal.body, /Text STOP to opt out/);
  assert.doesNotMatch(removal.body, /service was canceled/i);
});

test("prepared review tokens bind exact selected scope, channel, actor, fingerprint, and expiry", () => {
  const payload = { churchId: "church-a", teamId: "team-a", scheduleId: "schedule-a", actorUid: "editor-a",
    channel: "email", reviewId: "review-a", reviewFingerprint: "scope-fingerprint",
    recipients: [{ memberId: "member-a", scopeFingerprint: "change-fingerprint",
      destinationFingerprint: "private-destination-hash", currentAssignmentGenerations: [["occ", "cell", "gen"]] }] };
  const token = createScheduleChangeReviewToken({ secret: "review-secret", payload, now: 1000 });
  const decoded = verifyScheduleChangeReviewToken({ token, secret: "review-secret", now: 1001 });
  assert.equal(decoded.churchId, "church-a");
  assert.equal(decoded.teamId, "team-a");
  assert.equal(decoded.scheduleId, "schedule-a");
  assert.equal(decoded.actorUid, "editor-a");
  assert.equal(decoded.channel, "email");
  assert.equal(decoded.recipients[0].destinationFingerprint, "private-destination-hash");
  assert.equal(token.includes("@"), false);
  assert.equal(verifyScheduleChangeReviewToken({ token, secret: "wrong-secret", now: 1001 }), null);
  assert.equal(verifyScheduleChangeReviewToken({ token, secret: "review-secret", now: 301_000 }), null);
  assert.equal(verifyScheduleChangeReviewToken({ token, secret: "review-secret", now: 301_000,
    allowExpired: true }).reviewId, "review-a", "expired signatures remain usable only for deterministic operation recovery");
  assert.throws(() => createScheduleChangeReviewToken({ secret: "review-secret",
    payload: { ...payload, recipients: [] } }), /exact selected review scope/);
});
