import { AlertTriangle, CalendarDays, CheckCircle2, Mail, MessageSquareText } from "lucide-react";
import type { RefObject } from "react";
import Button from "../../../components/Button/Button";
import Modal from "../../../components/Modal/Modal";
import type { PublishedScheduleNotificationStatus, TeamSchedulePublicationOutcome } from "../../../api/authTypes";
import { getPublicationFeedback } from "./schedulePublicationFeedback";

export type SchedulePublicationReviewMode = "publish" | "continue" | "copy-link" | "unpublish";

type SchedulePublicationReviewProps = {
  open: boolean;
  mode: SchedulePublicationReviewMode;
  published: boolean;
  teamName: string;
  scheduleName: string;
  serviceDates: string[];
  filledPositions: number;
  requiredPositions: number;
  scheduledVolunteerCount: number;
  notificationStatus: PublishedScheduleNotificationStatus | null;
  publicationOutcome?: TeamSchedulePublicationOutcome;
  loading?: boolean;
  error?: string;
  changedDuringReview?: boolean;
  busy?: boolean;
  publicUrl?: string;
  confirmLabelOverride?: string;
  linkInputRef?: RefObject<HTMLInputElement | null>;
  onRetry?: () => void;
  onClose: () => void;
  onConfirm: () => void;
  onReviewMessages?: () => void;
};

const channelLabel = (channel: PublishedScheduleNotificationStatus["effectiveChannel"]) => {
  switch (channel) {
    case "email": return "Email";
    case "sms": return "Text message";
    case "both": return "Email and text message";
    default: return "Off";
  }
};

const channelIncludes = (channel: PublishedScheduleNotificationStatus["effectiveChannel"], target: "email" | "sms") =>
  channel === target || channel === "both";

const formatServiceDate = (value: string) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12));
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
};

const emailAvailability = (status: PublishedScheduleNotificationStatus, selected: boolean) => {
  if (!selected) return "Not selected";
  if (status.publicationReviewRevision?.hasExistingAction) return "This schedule already has automatic notification history; no duplicate will be queued";
  const willQueue = status.publicationReviewRevision?.willQueueChannels.email === true;
  if (status.emailServerGateEnabled === false) return `Temporarily unavailable${willQueue ? "; queued work will remain saved" : ""}`;
  if (status.emailProviderReady === false) return `Email setup is needed${willQueue ? "; queued work will remain saved" : ""}`;
  if (status.emailServerGateEnabled === undefined || status.emailProviderReady === undefined) {
    return "Current delivery readiness could not be confirmed";
  }
  return willQueue ? "Ready for delivery" : "Authorization is not active; no work will be queued";
};

const smsAvailability = (status: PublishedScheduleNotificationStatus, selected: boolean) => {
  if (!selected) return "Not selected";
  if (status.publicationReviewRevision?.hasExistingAction) return "This schedule already has automatic notification history; no duplicate will be queued";
  const willQueue = status.publicationReviewRevision?.willQueueChannels.sms === true;
  if (status.smsServerGateEnabled === false) return `Temporarily unavailable${willQueue ? "; queued work will remain saved" : ""}`;
  if (status.smsMessagingReady === false) return `Text message setup is needed${willQueue ? "; queued work will remain saved" : ""}`;
  if (status.smsServerGateEnabled === undefined || status.smsMessagingReady === undefined) {
    return "Current delivery readiness could not be confirmed";
  }
  return willQueue ? "Ready for delivery" : "Authorization is not active; no work will be queued";
};

const getConfirmationLabel = (
  mode: SchedulePublicationReviewMode,
  published: boolean,
  status: PublishedScheduleNotificationStatus | null,
) => {
  if (mode === "unpublish") return "Unpublish schedule";
  if (mode === "continue") return "Publish & Continue";
  if (mode === "copy-link") return published ? ("Copy link") : "Publish & Copy Link";
  if (published) return "Done";
  const channels = status?.publicationReviewRevision?.willQueueChannels;
  if (channels?.email && channels.sms) return "Publish & queue email and text";
  if (channels?.email) return "Publish & queue email";
  if (channels?.sms) return "Publish & queue text";
  return "Publish schedule";
};

const configuredChannelList = (channels?: { email?: boolean; sms?: boolean } | null) => {
  if (!channels) return "not determined";
  const names = [channels.email ? "email" : "", channels.sms ? "text messages" : ""].filter(Boolean);
  return names.length ? names.join(" and ") : "none";
};

const publishedNotificationSummary = (status: PublishedScheduleNotificationStatus | null) => {
  if (!status) return "Notification status is unavailable. Review Schedule messages for the latest status.";
  if (status.actionState === "pending" || status.actionState === "retryable_failure") {
    return "Automatic notifications are queued. Queueing doesn't mean a message was accepted or delivered.";
  }
  if (status.actionState === "claimed") {
    return "Automatic notifications are being sent. Provider acceptance and delivery status are tracked separately.";
  }
  if (status.actionState === "review_required") {
    return "Some delivery results need review before retrying.";
  }
  if (status.actionState === "completed") {
    return "Notification processing is complete. Provider acceptance does not confirm inbox delivery.";
  }
  if (status.actionState === "skipped") {
    return "No automatic notifications remain queued for this publication.";
  }
  return "No automatic notifications were queued for this publication.";
};

const SchedulePublicationReview = ({
  open,
  mode,
  published,
  teamName,
  scheduleName,
  serviceDates,
  filledPositions,
  requiredPositions,
  scheduledVolunteerCount,
  notificationStatus,
  publicationOutcome,
  loading = false,
  error = "",
  changedDuringReview = false,
  busy = false,
  publicUrl,
  confirmLabelOverride,
  linkInputRef,
  onRetry,
  onClose,
  onConfirm,
  onReviewMessages,
}: SchedulePublicationReviewProps) => {
  const unpublishing = mode === "unpublish";
  const dates = [...new Set(serviceDates.filter(Boolean))].sort();
  const displayDates = dates.slice(0, 4).map(formatServiceDate);
  const remainingDates = Math.max(0, dates.length - displayDates.length);
  const channel = notificationStatus?.effectiveChannel;
  const emailSelected = channelIncludes(channel, "email");
  const smsSelected = channelIncludes(channel, "sms");
  const hasStatusRevision = Boolean(notificationStatus?.publicationReviewRevision);
  const availabilityUnknown = Boolean(notificationStatus && (
    !hasStatusRevision ||
    (emailSelected && (notificationStatus.emailServerGateEnabled === undefined || notificationStatus.emailProviderReady === undefined)) ||
    (smsSelected && (notificationStatus.smsServerGateEnabled === undefined || notificationStatus.smsMessagingReady === undefined))
  ));
  const settingsReady = unpublishing || (mode === "copy-link" && published) ||
    (!loading && !error && hasStatusRevision && !availabilityUnknown);
  const confirmLabel = confirmLabelOverride || getConfirmationLabel(mode, published, notificationStatus);
  const title = unpublishing
    ? "Unpublish schedule?"
    : published
      ? "Schedule published"
      : "Review before publishing";

  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      title={title}
      description={unpublishing
        ? "Review what changes when this schedule is unpublished."
        : published
          ? mode === "copy-link"
            ? "The schedule is published. Copy its view-only link or review notification status."
            : "The schedule is published. Review the notification result."
          : "Review schedule visibility and notification settings before publishing."}
      size="md"
      busy={busy}
      contentPadding="p-4 sm:p-5"
    >
      {unpublishing ? (
        <div className="mb-4 space-y-2 rounded-md border border-amber-700/70 bg-amber-950/30 p-3 text-sm text-amber-100">
          <p>This schedule will no longer be visible to volunteers, and its view-only link will stop working.</p>
          <p>Queued automatic notifications may be canceled if they haven't started. A message already in progress may still send, and messages already sent can't be recalled.</p>
          <p>Assignments, responses, and notification history will stay saved. You can keep editing a published schedule without unpublishing it.</p>
        </div>
      ) : null}

      <div className="space-y-4">
        <section aria-label="Schedule summary" className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="min-w-0">
              <p className="text-xs font-medium uppercase tracking-wide text-gray-400">Team</p>
              <p className="break-words text-sm font-medium text-white">{teamName || "Team"}</p>
            </div>
            <div className="min-w-0">
              <p className="text-xs font-medium uppercase tracking-wide text-gray-400">Schedule</p>
              <p className="break-words text-sm font-medium text-white">{scheduleName || "Schedule"}</p>
            </div>
          </div>

          <div className="flex items-start gap-2 text-sm">
            <CalendarDays className="mt-0.5 size-4 shrink-0 text-gray-400" aria-hidden="true" />
            <div className="min-w-0">
              <p className="font-medium text-gray-200">Service dates</p>
              <p className="break-words text-gray-300">
                {displayDates.length ? displayDates.join(" · ") : "No service dates listed"}
                {remainingDates ? ` · and ${remainingDates} more` : ""}
              </p>
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-y border-gray-700 py-3 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-gray-400">Required positions filled</dt>
              <dd className="font-semibold tabular-nums text-white">{filledPositions} of {requiredPositions}</dd>
            </div>
            <div>
              <dt className="text-gray-400">Positions open</dt>
              <dd className="font-semibold tabular-nums text-white">{Math.max(requiredPositions - filledPositions, 0)}</dd>
            </div>
            <div>
              <dt className="text-gray-400">People scheduled</dt>
              <dd className="font-semibold tabular-nums text-white">{scheduledVolunteerCount}</dd>
            </div>
          </dl>
        </section>

        {mode === "copy-link" && publicUrl ? (
          <div className="space-y-1">
            <label htmlFor="published-team-schedule-link" className="text-sm font-medium text-gray-200">
              View-only schedule link
            </label>
            <input
              id="published-team-schedule-link"
              ref={linkInputRef}
              type="text"
              readOnly
              value={publicUrl}
              onFocus={(event) => event.currentTarget.select()}
              onClick={(event) => event.currentTarget.select()}
              className="min-h-11 w-full rounded border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-gray-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
              aria-describedby="published-team-schedule-link-help"
            />
            <p id="published-team-schedule-link-help" className="text-xs text-gray-400">
              If copying doesn't work, select the link and copy it manually.
            </p>
          </div>
        ) : null}

        {published && mode === "copy-link" && !publicationOutcome ? (
          <section aria-label="Notification status" role="status" className="flex flex-col items-start gap-2 border-t border-gray-700 pt-3 text-sm text-gray-300 sm:flex-row sm:items-center sm:justify-between">
            <p>{publishedNotificationSummary(notificationStatus)}</p>
            {onReviewMessages ? (
              <Button variant="tertiary" className="!min-h-[44px]" onClick={onReviewMessages}>Review messages</Button>
            ) : null}
          </section>
        ) : null}

        {mode === "continue" && !published && !unpublishing ? (
          <p className="border-l-2 border-sky-500 pl-3 text-sm text-gray-300">
            After publishing, you will review a separate manual email send. Automatic notifications shown below are background work and use the church and team settings.
          </p>
        ) : null}

        {!unpublishing && !published ? (
          <section aria-labelledby="publication-notifications-heading" className="space-y-2 border-t border-gray-700 pt-3">
            <div>
              <h3 id="publication-notifications-heading" className="text-sm font-semibold text-white">Automatic notifications</h3>
              {loading ? (
                <p role="status" className="text-sm text-gray-300">Checking the current church and team settings…</p>
              ) : error ? (
                <div className="flex flex-wrap items-center justify-between gap-2" role="alert">
                  <p className="text-sm text-amber-200">{error}</p>
                  {onRetry ? <Button variant="tertiary" className="!min-h-[44px]" onClick={onRetry}>Retry settings check</Button> : null}
                </div>
              ) : notificationStatus && !availabilityUnknown ? (
                <>
                  <p className="text-sm text-gray-300">
                    {channel && channel !== "off"
                      ? `${channelLabel(channel)} selected · ${notificationStatus.effectiveChannelSource === "team" ? "Set for this team" : "Inherited from church defaults"}`
                      : `No automatic notifications selected · ${notificationStatus.effectiveChannelSource === "team" ? "Set for this team" : "Inherited from church defaults"}`}
                  </p>
                  <p className="text-sm text-gray-300">
                    Configured channels: {channelLabel(channel)}. Durable notification work queued on publication: {configuredChannelList(notificationStatus.publicationReviewRevision?.willQueueChannels)}.
                  </p>
                  {emailSelected ? (
                    <p className="flex items-start gap-2 text-sm text-gray-300">
                      <Mail className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                      <span>Email: {emailAvailability(notificationStatus, true)}</span>
                    </p>
                  ) : null}
                  {smsSelected ? (
                    <p className="flex items-start gap-2 text-sm text-gray-300">
                      <MessageSquareText className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                      <span>Text message: {smsAvailability(notificationStatus, true)}</span>
                    </p>
                  ) : null}
                  {notificationStatus.publicationReviewRevision?.hasExistingAction ? (
                    <p className="flex items-start gap-2 text-xs text-gray-400">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                      <span>This schedule already has automatic notification history. Publishing will not queue a duplicate.</span>
                    </p>
                  ) : notificationStatus.publicationReviewRevision?.willQueueChannels.email || notificationStatus.publicationReviewRevision?.willQueueChannels.sms ? (
                    <p className="flex items-start gap-2 text-xs text-gray-400">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                      <span>Recipient eligibility is checked when notification work runs. Missing contact details, account preferences, or text consent can exclude people. Exact eligible counts aren't available until then.</span>
                    </p>
                  ) : (
                    <p className="flex items-start gap-2 text-xs text-gray-400">
                      <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                      <span>Publishing makes the schedule visible to volunteers. No automatic messages will be queued with these settings.</span>
                    </p>
                  )}
                </>
              ) : notificationStatus ? (
                <div className="flex flex-wrap items-center justify-between gap-2" role="alert">
                  <p className="text-sm text-amber-200">Notification availability couldn't be confirmed. Refresh the settings check before publishing.</p>
                  {onRetry ? <Button variant="tertiary" className="!min-h-[44px]" onClick={onRetry}>Retry settings check</Button> : null}
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2" role="alert">
                  <p className="text-sm text-amber-200">Current notification settings couldn't be loaded. Refresh the settings check before publishing.</p>
                  {onRetry ? <Button variant="tertiary" className="!min-h-[44px]" onClick={onRetry}>Retry settings check</Button> : null}
                </div>
              )}
            </div>

            {!loading && !error && notificationStatus && !availabilityUnknown && (
              <details className="text-xs text-gray-400">
                <summary className="min-h-11 cursor-pointer py-3 font-medium text-gray-300">How recipient checks work</summary>
                <p className="pb-2">Delivery readiness is separate from queueing: authorized work is saved even when a provider is temporarily unavailable. Recipient eligibility is checked during background processing. A queued notification isn't proof that a message was accepted by a provider or delivered to a volunteer. Review Schedule messages for the latest counts and results.</p>
              </details>
            )}
          </section>
        ) : null}

        {published && !unpublishing && publicationOutcome ? (
          <section aria-label="Publication result" role="status" className="space-y-2 rounded-md border border-gray-700 bg-gray-900/70 p-3 text-sm text-gray-200">
            <p className="font-medium text-white">{getPublicationFeedback(notificationStatus, publicationOutcome).message}</p>
            {publicationOutcome.queued ? (
              <p className="text-xs text-gray-400">Recipient checks happen in the background. Queued does not mean provider accepted or delivered.</p>
            ) : null}
            {onReviewMessages ? (
              <Button variant="tertiary" className="min-h-11" onClick={onReviewMessages}>Review messages</Button>
            ) : null}
          </section>
        ) : null}

        {changedDuringReview && !unpublishing ? (
          <p role="alert" className="border-l-2 border-amber-400 pl-3 text-sm text-amber-200">
            The schedule or notification settings changed while this review was open. Review the updated details before continuing.
          </p>
        ) : null}

        <div className="flex flex-col-reverse gap-2 border-t border-gray-700 pt-3 sm:flex-row sm:justify-end">
          <Button
            variant="secondary"
            className="!min-h-[44px] w-full justify-center sm:w-auto"
            disabled={busy}
            onClick={onClose}
          >
            {published && mode === "copy-link" ? "Done" : "Cancel"}
          </Button>
          <Button
            variant={unpublishing ? "destructive" : "cta"}
            className="!min-h-[44px] w-full justify-center sm:w-auto"
            disabled={busy || (!unpublishing && !settingsReady)}
            isLoading={busy || loading}
            onClick={onConfirm}
          >
            {loading ? "Checking settings…" : confirmLabel}
          </Button>
        </div>
      </div>
    </Modal>
  );
};

export default SchedulePublicationReview;
