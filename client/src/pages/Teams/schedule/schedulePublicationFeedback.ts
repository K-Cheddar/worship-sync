import type {
  PublishedScheduleNotificationStatus,
  TeamSchedulePublicationOutcome,
} from "../../../api/authTypes";

type PublicationFeedback = {
  message: string;
  tone: "success" | "warning";
};

const channelIncludes = (
  channel: PublishedScheduleNotificationStatus["effectiveChannel"] | TeamSchedulePublicationOutcome["effectiveChannel"],
  target: "email" | "sms",
) => channel === target || channel === "both";

const hasSelectedChannelNotQueued = (
  effectiveChannel: PublishedScheduleNotificationStatus["effectiveChannel"] | TeamSchedulePublicationOutcome["effectiveChannel"],
  queuedChannels: { email?: boolean; sms?: boolean } | undefined,
) => Boolean(
  (channelIncludes(effectiveChannel, "email") && !queuedChannels?.email) ||
  (channelIncludes(effectiveChannel, "sms") && !queuedChannels?.sms),
);

const selectedChannelIsUnavailable = (status: PublishedScheduleNotificationStatus | null) => Boolean(
  status && (
    (channelIncludes(status.effectiveChannel, "email") &&
      (status.emailServerGateEnabled === false || status.emailProviderReady === false)) ||
    (channelIncludes(status.effectiveChannel, "sms") &&
      (status.smsServerGateEnabled === false || status.smsMessagingReady === false))
  ),
);

const notificationIssuesRemain = (status: PublishedScheduleNotificationStatus) => {
  const result = status.result || {};
  const excluded = Number(result.noEmailContactCount || 0) + Number(result.preferenceSkippedCount || 0) +
    Number(result.suppressedCount || 0) + Number(result.smsExcludedCount || 0);
  const issues = Number(result.failedCount || 0) + Number(result.uncertainCount || 0) +
    Number(result.smsFailedCount || 0) + Number(result.smsUncertainCount || 0) +
    Number(result.smsReviewRequiredCount || 0);
  return Boolean(excluded || issues);
};

/** Keeps transient delivery retries distinct from channel configuration/readiness. */
export const getPublicationFeedback = (
  status: PublishedScheduleNotificationStatus | null,
  outcome?: TeamSchedulePublicationOutcome | null,
): PublicationFeedback => {
  if (outcome?.existing) {
    const existingState = status?.actionState || outcome.actionState;
    if (existingState === "retryable_failure") {
      return {
        message: "Schedule published. Existing notification work is queued and waiting to retry; no duplicate was created.",
        tone: "warning",
      };
    }
    if (existingState === "claimed") {
      return {
        message: "Schedule published. Existing notification work is in progress; no duplicate was created.",
        tone: "success",
      };
    }
    if (existingState === "review_required") {
      return {
        message: "Schedule published. Existing delivery results need review; no duplicate was created.",
        tone: "warning",
      };
    }
    if (existingState === "completed") {
      return status && notificationIssuesRemain(status)
        ? {
          message: "Schedule published. Existing delivery results need review; no duplicate was created.",
          tone: "warning",
        }
        : {
          message: "Schedule published. Existing notification processing is complete; no duplicate was created.",
          tone: "success",
        };
    }
    if (existingState === "pending") {
      return {
        message: "Schedule published. Existing notification work is queued; no duplicate was created.",
        tone: "success",
      };
    }
    return {
      message: "Schedule published. An existing automatic notification action was found, so no duplicate was created.",
      tone: "warning",
    };
  }

  if (outcome?.queued) {
    const channels = [outcome.channels.email ? "email" : "", outcome.channels.sms ? "text" : ""]
      .filter(Boolean).join(" and ");
    const selectedNotQueued = hasSelectedChannelNotQueued(outcome.effectiveChannel, outcome.channels);
    if (status?.actionState === "retryable_failure" || outcome.actionState === "retryable_failure") {
      return {
        message: `Schedule published. Automatic ${channels || "notification"} work is queued and waiting to retry.${selectedNotQueued ? " A selected channel was not queued." : ""} Review Schedule messages for the latest status.`,
        tone: "warning",
      };
    }
    const unavailable = selectedChannelIsUnavailable(status);
    return {
      message: `Schedule published. Automatic ${channels || "notification"} notifications were queued.${selectedNotQueued
        ? " A selected channel was not queued."
        : unavailable ? " A selected channel is currently unavailable; queued work remains in the notification queue." : ""} Review Schedule messages for provider acceptance and delivery status.`,
      tone: selectedNotQueued || unavailable ? "warning" : "success",
    };
  }

  if (outcome?.reason === "off") {
    return {
      message: "Schedule published. No automatic notifications were queued because the effective setting is Off.",
      tone: "success",
    };
  }
  if (outcome?.reason === "unavailable") {
    return {
      message: "Schedule published. No automatic notifications were queued because the selected channel is not currently authorized and ready.",
      tone: "warning",
    };
  }
  if (!status) {
    return {
      message: "Schedule published. Volunteers can now view it. Review Schedule messages to confirm notification status.",
      tone: "warning",
    };
  }
  if (status.actionState === "retryable_failure") {
    return {
      message: "Schedule published. Notifications are queued and waiting to retry. Review Schedule messages for the latest status.",
      tone: "warning",
    };
  }
  if (status.actionState === "pending") {
    const selectedNotQueued = hasSelectedChannelNotQueued(status.effectiveChannel, status.channels);
    const unavailable = selectedChannelIsUnavailable(status);
    return {
      message: selectedNotQueued
        ? "Schedule published. Notifications are queued, but a selected channel was not queued. Review Schedule messages."
        : unavailable
          ? "Schedule published. Notifications are queued, and a selected channel is currently unavailable. Review Schedule messages."
          : "Schedule published. Volunteers can now view it. Notifications have been queued.",
      tone: selectedNotQueued || unavailable ? "warning" : "success",
    };
  }
  if (status.actionState === "claimed") {
    return {
      message: "Schedule published. Volunteers can now view it. Notification work is in progress.",
      tone: "success",
    };
  }
  if (status.actionState === "review_required") {
    return {
      message: "Schedule published. Some volunteers may not receive a message. Review Schedule messages.",
      tone: "warning",
    };
  }
  if (status.actionState === "completed") {
    return notificationIssuesRemain(status)
      ? {
        message: "Schedule published. Some volunteers may not receive a message. Review recipients and delivery status.",
        tone: "warning",
      }
      : {
        message: "Schedule published. Notification processing is complete. Check provider status in Schedule messages.",
        tone: "success",
      };
  }
  if (status.actionState === "skipped") {
    return {
      message: "Schedule published. No automatic notifications were queued.",
      tone: "warning",
    };
  }
  return {
    message: "Schedule published. Volunteers can now view it. No automatic notifications were queued.",
    tone: "success",
  };
};

export const getPublishedNotificationBanner = (
  status: PublishedScheduleNotificationStatus | null,
  loading: boolean,
) => {
  if (loading && !status) return { message: "Checking notification status…", needsAttention: false };
  if (!status) return { message: "Notification status unavailable. Review messages.", needsAttention: true };
  if (status.actionState === "retryable_failure") {
    return { message: "Notifications are queued and waiting to retry.", needsAttention: true };
  }
  if (status.actionState === "pending") {
    const selectedNotQueued = hasSelectedChannelNotQueued(status.effectiveChannel, status.channels);
    const unavailable = selectedChannelIsUnavailable(status);
    return {
      message: selectedNotQueued
        ? "Notifications are queued, but a selected channel was not queued."
        : unavailable
          ? "Notifications are queued; a selected channel is currently unavailable."
          : "Notifications are queued.",
      needsAttention: selectedNotQueued || unavailable,
    };
  }
  if (status.actionState === "claimed") return { message: "Notifications are in progress.", needsAttention: false };
  if (["review_required", "skipped"].includes(status.actionState)) {
    return { message: "Notification issues need attention.", needsAttention: true };
  }
  if (status.actionState === "completed") {
    return notificationIssuesRemain(status)
      ? { message: "Some volunteers may not receive a message. Review recipients.", needsAttention: true }
      : { message: "Notification processing is complete.", needsAttention: false };
  }
  return { message: "No automatic notifications were queued for this publication.", needsAttention: false };
};
