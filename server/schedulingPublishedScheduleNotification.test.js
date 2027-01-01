import test from "node:test";
import assert from "node:assert/strict";
import { combinePublishedScheduleNotificationResults } from "./schedulingPublishedScheduleNotification.js";

test("an unselected email channel is neutral while SMS recipients remain pending", () => {
  const result = combinePublishedScheduleNotificationResults({
    emailSelected: false,
    smsSelected: true,
    email: { completed: true, skipped: true, lifecycle: "published_schedule_email_not_selected" },
    sms: { completed: false, retryAt: "2026-12-02T15:00:30.000Z", smsPendingCount: 4, smsQueuedCount: 4 },
  });
  assert.equal(result.skipped, false);
  assert.equal(result.completed, false);
  assert.equal(result.retryAt, "2026-12-02T15:00:30.000Z");
  assert.equal(result.smsPendingCount, 4);
  assert.equal(result.emailSelected, false);
  assert.equal(result.smsSelected, true);
});

test("Both keeps accepted email evidence while SMS work continues", () => {
  const result = combinePublishedScheduleNotificationResults({
    emailSelected: true,
    smsSelected: true,
    email: { completed: true, acceptedCount: 6, lifecycle: "published_schedule_email_complete" },
    sms: { completed: false, retryAt: "2026-12-02T15:00:30.000Z", smsAcceptedCount: 2,
      smsPendingCount: 3, smsQueuedCount: 3, smsAcceptedSegmentCount: 2 },
  });
  assert.equal(result.skipped, false);
  assert.equal(result.completed, false);
  assert.equal(result.acceptedCount, 6);
  assert.equal(result.emailCompleted, true);
  assert.equal(result.emailLifecycle, "published_schedule_email_complete");
  assert.equal(result.smsCompleted, false);
  assert.equal(result.smsPendingCount, 3);
  assert.equal(result.smsAcceptedCount, 2);
  assert.equal(result.lifecycle, "published_schedule_notifications_pending");
});

test("a terminal review on email remains visible without stopping pending SMS", () => {
  const result = combinePublishedScheduleNotificationResults({
    emailSelected: true,
    smsSelected: true,
    email: { completed: false, reviewRequired: true, lifecycle: "published_schedule_email_review_required" },
    sms: { completed: false, retryAt: "2026-12-02T15:00:30.000Z", smsPendingCount: 1 },
  });
  assert.equal(result.completed, false);
  assert.equal(result.reviewRequired, false, "the combined action is still pending while SMS remains active");
  assert.deepEqual(result.reviewRequiredChannels, ["email"]);
  assert.equal(result.emailReviewRequired, true);
  assert.equal(result.smsCompleted, false);
});

test("when all selected channels are terminal, review stays visible or the action completes", () => {
  const review = combinePublishedScheduleNotificationResults({
    emailSelected: true, smsSelected: true,
    email: { completed: true, acceptedCount: 1 },
    sms: { completed: false, reviewRequired: true, smsReviewRequiredCount: 1 },
  });
  assert.equal(review.completed, false);
  assert.equal(review.reviewRequired, true);
  assert.deepEqual(review.reviewRequiredChannels, ["sms"]);

  const complete = combinePublishedScheduleNotificationResults({
    emailSelected: true, smsSelected: true,
    email: { completed: true, acceptedCount: 1 },
    sms: { completed: true, smsAcceptedCount: 1, smsAcceptedSegmentCount: 1 },
  });
  assert.equal(complete.completed, true);
  assert.equal(complete.skipped, false);
  assert.equal(complete.acceptedCount, 1);
  assert.equal(complete.smsAcceptedCount, 1);
});
