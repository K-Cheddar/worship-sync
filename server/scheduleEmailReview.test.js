import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  createScheduleEmailReviewToken,
  canonicalScheduleEmailAssignments,
  canonicalScheduleEmailSlots,
  isScheduleEmailRosterMemberOwned,
  legacyScheduleEmailReviewSnapshot,
  scheduleEmailDestinationFingerprint,
  scheduleEmailReviewFingerprint,
  scheduleEmailReviewSnapshot,
  scheduleEmailMessageFingerprint,
  verifyScheduleEmailReviewToken,
} from "./scheduleEmailReview.js";

const secret = "unit-test-only-schedule-review-secret";

test("schedule email review v2 binds its private review digest and exact audience for five minutes", () => {
  const now = Date.parse("2026-12-06T12:00:00.000Z");
  const token = createScheduleEmailReviewToken({ secret, now, payload: {
    churchId: "church-a", scheduleId: "schedule-a", actorUid: "leader-a",
    scheduleSnapshot: "snapshot-a", reviewId: "review-a", reviewFingerprint: "digest-a",
    memberIds: ["member-b", "member-a", "member-a"],
  } });
  const payload = verifyScheduleEmailReviewToken({ token, secret, now });
  assert.deepEqual(payload, { v: 2, churchId: "church-a", scheduleId: "schedule-a", actorUid: "leader-a",
    scheduleSnapshot: "snapshot-a", reviewId: "review-a", reviewFingerprint: "digest-a", channel: "email",
    memberIds: ["member-a", "member-b"], expiresAt: now + 5 * 60_000 });
  assert.equal(verifyScheduleEmailReviewToken({ token, secret, now: now + 5 * 60_000 }), null);
  assert.equal(verifyScheduleEmailReviewToken({ token, secret, now: now + 5 * 60_000, allowExpired: true })?.reviewId,
    "review-a", "expired signed reviews can be checked for recovery without authorizing new work");
  assert.equal(verifyScheduleEmailReviewToken({ token, secret: "other-secret", now }), null);
  assert.equal(verifyScheduleEmailReviewToken({ token: `${token}x`, secret, now }), null);
  assert.throws(() => createScheduleEmailReviewToken({ secret, now, payload: {
    churchId: "church-a", scheduleId: "schedule-a", actorUid: "leader-a", scheduleSnapshot: "snapshot-a",
    reviewId: "review-a", reviewFingerprint: "digest-a", memberIds: Array.from({ length: 201 }, (_, index) => `member-${index}`),
  } }));
});

test("legacy v1 schedule email review tokens remain verifiable", () => {
  const now = Date.parse("2026-12-06T12:00:00.000Z");
  const payload = { v: 1, churchId: "church-a", scheduleId: "schedule-a", actorUid: "leader-a",
    scheduleSnapshot: "legacy-snapshot", memberIds: ["member-a"], expiresAt: now + 60_000 };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
  assert.deepEqual(verifyScheduleEmailReviewToken({ token: `${encoded}.${signature}`, secret, now }), payload);
});

test("schedule email snapshots are stable to object key order and change when a reviewed assignment changes", () => {
  const first = { scheduleId: "s", churchId: "c", teamId: "t", assignments: { occurrence: { position: "member" } }, occurrences: [{ occurrenceId: "occurrence", name: "Sunday" }] };
  const same = { occurrences: [{ name: "Sunday", occurrenceId: "occurrence" }], assignments: { occurrence: { position: "member" } }, teamId: "t", churchId: "c", scheduleId: "s" };
  assert.equal(scheduleEmailReviewSnapshot(first), scheduleEmailReviewSnapshot(same));
  assert.notEqual(scheduleEmailReviewSnapshot(first), scheduleEmailReviewSnapshot({ ...same, assignments: { occurrence: { position: "other-member" } } }));
  assert.notEqual(legacyScheduleEmailReviewSnapshot(first), legacyScheduleEmailReviewSnapshot({ ...first, updatedAt: "later" }));
});

test("schedule email fingerprints bind recipient destinations and message details without exposing them", () => {
  const first = scheduleEmailDestinationFingerprint({ secret, email: " Leader@Example.org " });
  assert.equal(first, scheduleEmailDestinationFingerprint({ secret, email: "leader@example.org" }));
  assert.notEqual(first, scheduleEmailDestinationFingerprint({ secret, email: "other@example.org" }));
  const digest = scheduleEmailReviewFingerprint({ secret, value: { assignments: [{ position: "Keys", service: "Sunday" }] } });
  assert.equal(digest, scheduleEmailReviewFingerprint({ secret, value: { assignments: [{ service: "Sunday", position: "Keys" }] } }));
  assert.notEqual(digest, scheduleEmailReviewFingerprint({ secret, value: { assignments: [{ position: "Keys", service: "Easter" }] } }));
  assert.equal(first.includes("leader@example.org"), false);
});

test("schedule email content canonicalization is stable across assignment and object ordering", () => {
  const first = [
    { occurrenceId: "late", cellKey: "z::late", assignmentGeneration: "g2", serviceName: "Later", startsAt: "2027-01-02T10:00:00Z", positionName: "Worship" },
    { occurrenceId: "same-b", cellKey: "p2::b", assignmentGeneration: "g1", serviceName: "Same", startsAt: "2027-01-01T10:00:00Z", positionName: "Keys" },
    { occurrenceId: "same-b", cellKey: "p1::b", assignmentGeneration: "g0", serviceName: "Same", startsAt: "2027-01-01T10:00:00Z", positionName: "Vocals" },
    { occurrenceId: "same-a", cellKey: "p3::a", assignmentGeneration: "g3", serviceName: "Same", startsAt: "2027-01-01T10:00:00Z", positionName: "Drums" },
  ];
  const reordered = first.slice().reverse().map((slot) => Object.fromEntries(Object.entries(slot).reverse()));
  assert.deepEqual(canonicalScheduleEmailSlots(first), canonicalScheduleEmailSlots(reordered));
  assert.deepEqual(canonicalScheduleEmailAssignments(first), canonicalScheduleEmailAssignments(reordered));
  assert.equal(scheduleEmailMessageFingerprint({ secret, templateVersion: "v1", churchName: "Church",
    teamName: "Team", memberFirstName: "James", timeZone: "UTC", slots: first }),
  scheduleEmailMessageFingerprint({ secret, templateVersion: "v1", churchName: "Church",
    teamName: "Team", memberFirstName: "James", timeZone: "UTC", slots: reordered }));
  assert.notEqual(scheduleEmailMessageFingerprint({ secret, templateVersion: "v1", churchName: "Church",
    teamName: "Team", memberFirstName: "James", timeZone: "UTC", slots: first }),
  scheduleEmailMessageFingerprint({ secret, templateVersion: "v1", churchName: "Church",
    teamName: "Team", memberFirstName: "James", timeZone: "UTC", slots: first.slice(1) }));
});

test("schedule email roster validation requires tenant ownership and active status", () => {
  assert.equal(isScheduleEmailRosterMemberOwned({ churchId: "church-a", memberId: "member-a" }, "church-a"), true);
  assert.equal(isScheduleEmailRosterMemberOwned({ churchId: "church-b", memberId: "member-a" }, "church-a"), false);
  assert.equal(isScheduleEmailRosterMemberOwned({ churchId: "church-a", status: "inactive" }, "church-a"), false);
});
