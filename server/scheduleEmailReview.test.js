import test from "node:test";
import assert from "node:assert/strict";
import {
  createScheduleEmailReviewToken,
  scheduleEmailReviewSnapshot,
  verifyScheduleEmailReviewToken,
} from "./scheduleEmailReview.js";

const secret = "unit-test-only-schedule-review-secret";

test("schedule email review binds an exact audience and expires after five minutes", () => {
  const now = Date.parse("2026-12-06T12:00:00.000Z");
  const token = createScheduleEmailReviewToken({ secret, now, payload: {
    churchId: "church-a", scheduleId: "schedule-a", actorUid: "leader-a",
    scheduleSnapshot: "snapshot-a", memberIds: ["member-b", "member-a", "member-a"],
  } });
  assert.deepEqual(verifyScheduleEmailReviewToken({ token, secret, now }), {
    v: 1, churchId: "church-a", scheduleId: "schedule-a", actorUid: "leader-a",
    scheduleSnapshot: "snapshot-a", memberIds: ["member-a", "member-b"], expiresAt: now + 5 * 60_000,
  });
  assert.equal(verifyScheduleEmailReviewToken({ token, secret, now: now + 5 * 60_000 }), null);
  assert.equal(verifyScheduleEmailReviewToken({ token, secret: "other-secret", now }), null);
  assert.equal(verifyScheduleEmailReviewToken({ token: `${token}x`, secret, now }), null);
});

test("schedule email snapshots are stable to object key order and change when a reviewed assignment changes", () => {
  const first = { scheduleId: "s", churchId: "c", teamId: "t", assignments: { occurrence: { position: "member" } }, occurrences: [{ occurrenceId: "occurrence", name: "Sunday" }] };
  const same = { occurrences: [{ name: "Sunday", occurrenceId: "occurrence" }], assignments: { occurrence: { position: "member" } }, teamId: "t", churchId: "c", scheduleId: "s" };
  assert.equal(scheduleEmailReviewSnapshot(first), scheduleEmailReviewSnapshot(same));
  assert.notEqual(scheduleEmailReviewSnapshot(first), scheduleEmailReviewSnapshot({ ...same, assignments: { occurrence: { position: "other-member" } } }));
});
