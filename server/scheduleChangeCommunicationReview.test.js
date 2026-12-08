import test from "node:test";
import assert from "node:assert/strict";
import { createTeamScheduleChangeBaseline, diffTeamScheduleChangeBaseline } from "./teamScheduleChangeTracking.js";
import { createScheduleCommunicationContentSnapshot } from "./scheduleCommunicatedState.js";
import { createScheduleChangeReviewToken, reconcileScheduleCommunicationProposals, renderScheduleChangePreview,
  verifyScheduleChangeReviewToken } from "./scheduleChangeCommunicationReview.js";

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
const accepted = (assignment, { channel = "email", purpose = "schedule_initial_notification", acceptedAt = "2026-12-07T11:00:00.000Z" } = {}) => {
  const snapshot = createScheduleCommunicationContentSnapshot({
    recipientId: assignment.memberId,
    channel,
    purpose,
    templateVersion: "initial-v1",
    messageFingerprint: `fingerprint-${acceptedAt}`,
    assignments: [assignment],
  });
  return { recipientId: assignment.memberId, channel, purpose, state: "provider_accepted", acceptedAt,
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
      occurrenceId: current.occurrenceId, cellKey: current.cellKey }] });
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
    legacyCoverage: [{ recipientId: "member-a", logicalOccurrenceId: "service-a@2026-12-13", cellKey: "camera::0" }] });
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
  assert.throws(() => createScheduleChangeReviewToken({ secret: "review-secret",
    payload: { ...payload, recipients: [] } }), /exact selected review scope/);
});
