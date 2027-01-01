import type { PublishedScheduleNotificationStatus } from "../../../api/authTypes";
import { getPublicationFeedback, getPublishedNotificationBanner } from "./schedulePublicationFeedback";

const status = (overrides: Partial<PublishedScheduleNotificationStatus> = {}): PublishedScheduleNotificationStatus => ({
  enabled: true,
  channels: { email: true, sms: false },
  effectiveChannel: "email",
  emailServerGateEnabled: true,
  emailProviderReady: true,
  published: true,
  actionState: "pending",
  ...overrides,
});

describe("published schedule notification feedback", () => {
  it("reports retryable work as waiting to retry even when current provider readiness is false", () => {
    const retrying = status({ actionState: "retryable_failure", emailProviderReady: false });
    const banner = getPublishedNotificationBanner(retrying, false);
    const result = getPublicationFeedback(retrying, {
      queued: true,
      existing: false,
      effectiveChannel: "email",
      source: "church",
      channels: { email: true, sms: false },
      actionState: "retryable_failure",
      reason: "queued",
    });

    expect(banner).toEqual({ message: "Notifications are queued and waiting to retry.", needsAttention: true });
    expect(result.message).toMatch(/queued and waiting to retry/i);
    expect(result.message).not.toMatch(/channel is currently unavailable/i);
  });

  it("preserves retry status when publication finds an existing action", () => {
    const result = getPublicationFeedback(status({ actionState: "retryable_failure", emailProviderReady: false }), {
      queued: false,
      existing: true,
      effectiveChannel: "email",
      source: "church",
      channels: { email: true, sms: false },
      actionState: "retryable_failure",
      reason: "existing",
    });

    expect(result.message).toMatch(/queued and waiting to retry; no duplicate was created/i);
    expect(result.message).not.toMatch(/channel is currently unavailable/i);
  });

  it("distinguishes a selected channel that was not queued from a temporary delivery outage", () => {
    const pending = status({
      effectiveChannel: "both",
      channels: { email: true, sms: false },
      smsServerGateEnabled: false,
      smsMessagingReady: false,
    });

    expect(getPublishedNotificationBanner(pending, false).message).toMatch(/selected channel was not queued/i);
    expect(getPublicationFeedback(pending).message).toMatch(/selected channel was not queued/i);
  });

  it("reports current unavailability only when the channel is still queued", () => {
    const pending = status({
      channels: { email: true, sms: false },
      emailServerGateEnabled: false,
    });

    expect(getPublishedNotificationBanner(pending, false).message).toMatch(/currently unavailable/i);
    expect(getPublicationFeedback(pending).message).toMatch(/currently unavailable/i);
  });

  it("uses clear lifecycle language for queued, in-progress, review, and complete work", () => {
    expect(getPublishedNotificationBanner(status({ actionState: "pending" }), false).message).toBe("Notifications are queued.");
    expect(getPublishedNotificationBanner(status({ actionState: "claimed" }), false).message).toBe("Notifications are in progress.");
    expect(getPublishedNotificationBanner(status({ actionState: "review_required" }), false).message).toBe("Notification issues need attention.");
    expect(getPublishedNotificationBanner(status({ actionState: "completed" }), false).message).toBe("Notification processing is complete.");
  });
});
