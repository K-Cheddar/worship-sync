import { canAuthorizeHistoricalEmail } from "../../../../../shared/schedulingAutomationPolicy";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Button from "../../../components/Button/Button";
import Modal from "../../../components/Modal/Modal";
import Select from "../../../components/Select/Select";
import { Link } from "react-router-dom";
import {
  getSchedulingCycle,
  getSchedulingAutomation,
  previewSchedulingCycle,
  saveChurchSchedulingDefaults,
  saveTeamSchedulingOverride,
  setAvailabilityAutomation,
  setAvailabilityEmailDelivery,
  setAutomaticDraftPreparation,
  setAutomaticPublishedScheduleNotifications,
  setAssignmentConfirmationFollowUps,
  setUpcomingServiceReminders,
  authorizeSchedulingDraftPreparation,
  authorizeSchedulingEmailCatchUp,
  setAutomaticSmsDeliveryAuthorization,
  type SchedulingAutomationResponse,
} from "../../../api/auth";
import type {
  SchedulingAutomationSettings,
  SchedulingCycleAction,
  SchedulingCycleRecord,
} from "../../../api/authTypes";

type OverrideMode = "inherit" | "customize" | "disabled";
type DraftPreparationMode = "inherit" | "disabled";
type PublishedChannelSetting = "inherit" | "off" | "email" | "sms" | "both";
type NotificationChannel = Exclude<PublishedChannelSetting, "inherit">;
type ConfirmationFollowUpsMode = "inherit" | "customize" | "disabled";
type UpcomingServiceRemindersMode = "inherit" | "customize" | "disabled";
type SettingsScope = "church" | "team";
type PlannedCycle = {
  cycle: SchedulingCycleRecord;
  actions: SchedulingCycleAction[];
  requestTiming?: { eligible: boolean; status: string; reason: string | null } | null;
};

const actionTitles: Record<string, string> = {
  availability_request: "Request availability",
  availability_email_delivery: "Deliver initial availability requests",
  availability_follow_up: "Remind nonresponders",
  leader_summary: "Send leaders a response summary",
  availability_response_deadline: "Availability response deadline",
  prepare_schedule_draft: "Prepare the schedule draft",
  draft_ready_notification: "Notify leaders the draft is ready",
  manual_review_and_publish: "Review and publish",
};

const formatPlainDate = (date: string, includeYear = false) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  return new Intl.DateTimeFormat(undefined, {
    timeZone: "UTC",
    month: "long",
    day: "numeric",
    ...(includeYear ? { year: "numeric" as const } : {}),
  }).format(new Date(`${date}T12:00:00.000Z`));
};

const periodName = (periodId: string) => {
  const [year, month] = periodId.split("-").map(Number);
  if (!year || !month) return periodId;
  return new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(year, month - 1, 1, 12)));
};

const cycleFromSaved = (cycle: SchedulingCycleRecord, actions: SchedulingCycleAction[]): PlannedCycle => ({
  cycle,
  actions: [...actions].sort((left, right) =>
    String(left.localDate || "9999-12-31").localeCompare(String(right.localDate || "9999-12-31"))),
});

const cloneSettings = (settings: SchedulingAutomationSettings): SchedulingAutomationSettings => ({ ...settings });

const channelIncludes = (channel: NotificationChannel | null | undefined, selected: "email" | "sms") =>
  channel === selected || channel === "both";

const hasAuthorizedAssignmentChannel = (channel: NotificationChannel | null | undefined,
  defaults: SchedulingAutomationResponse["defaults"],
) => (channelIncludes(channel, "email") && defaults.availabilityEmailDeliveryEnabled === true) ||
  (channelIncludes(channel, "sms") && defaults.automaticSmsDeliveryEnabled === true &&
    Boolean(defaults.automaticSmsDeliveryAuthorizedBy));

const SettingsFields = ({
  settings,
  disabled,
  onChange,
}: {
  settings: SchedulingAutomationSettings;
  disabled: boolean;
  onChange: (next: SchedulingAutomationSettings) => void;
}) => (
  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
    <label className="flex flex-col gap-1 text-sm text-gray-200">
      <span>Prepare the schedule by day</span>
      <input
        aria-label="Prepare the schedule by day"
        type="number"
        min={1}
        max={31}
        value={settings.preparationDay}
        disabled={disabled}
        onChange={(event) => onChange({ ...settings, preparationDay: Number(event.target.value) })}
        className="h-10 rounded-md border border-gray-600 bg-gray-900 px-3 text-gray-100 disabled:opacity-60"
      />
      <span className="text-xs text-gray-400">In the month before the schedule period. Short months use their last day.</span>
    </label>
    <label className="flex flex-col gap-1 text-sm text-gray-200">
      <span>Request availability</span>
      <span className="flex items-center gap-2">
        <input
          aria-label="Availability request lead days"
          type="number"
          min={1}
          max={60}
          value={settings.availabilityRequestLeadDays}
          disabled={disabled}
          onChange={(event) => onChange({ ...settings, availabilityRequestLeadDays: Number(event.target.value) })}
          className="h-10 w-24 rounded-md border border-gray-600 bg-gray-900 px-3 text-gray-100 disabled:opacity-60"
        />
        <span>days before preparation</span>
      </span>
      <span className="text-xs text-gray-400">Follow-up and leader summary are calculated from this date.</span>
    </label>
    <label className="flex flex-col gap-1 text-sm text-gray-200">
      <span>Follow-up nonresponders</span>
      <span className="flex items-center gap-2">
        <input
          aria-label="Follow-up days after request"
          type="number"
          min={1}
          max={14}
          value={settings.followUpAfterDays}
          disabled={disabled}
          onChange={(event) => onChange({ ...settings, followUpAfterDays: Number(event.target.value) })}
          className="h-10 w-24 rounded-md border border-gray-600 bg-gray-900 px-3 text-gray-100 disabled:opacity-60"
        />
        <span>days after request</span>
      </span>
    </label>
    <label className="flex flex-col gap-1 text-sm text-gray-200">
      <span>Send leader summary</span>
      <span className="flex items-center gap-2">
        <input
          aria-label="Leader summary days after follow-up"
          type="number"
          min={1}
          max={14}
          value={settings.leaderSummaryAfterDays}
          disabled={disabled}
          onChange={(event) => onChange({ ...settings, leaderSummaryAfterDays: Number(event.target.value) })}
          className="h-10 w-24 rounded-md border border-gray-600 bg-gray-900 px-3 text-gray-100 disabled:opacity-60"
        />
        <span>days after follow-up</span>
      </span>
    </label>
    <label className="flex flex-col gap-1 text-sm text-gray-200">
      <span>Volunteer response deadline</span>
      <span className="flex items-center gap-2">
        <input
          aria-label="Availability response deadline lead days"
          type="number"
          min={1}
          max={14}
          value={settings.availabilityResponseLeadDays}
          disabled={disabled}
          onChange={(event) => onChange({ ...settings, availabilityResponseLeadDays: Number(event.target.value) })}
          className="h-10 w-24 rounded-md border border-gray-600 bg-gray-900 px-3 text-gray-100 disabled:opacity-60"
        />
        <span>days before preparation</span>
      </span>
      <span className="text-xs text-gray-400">Default: 3 days. This leaves time for leaders to prepare.</span>
    </label>
    <label className="flex flex-col gap-1 text-sm text-gray-200 sm:col-span-2">
      <span>Local execution time</span>
      <input
        aria-label="Local execution time"
        type="time"
        value={settings.localExecutionTime}
        disabled={disabled}
        onChange={(event) => onChange({ ...settings, localExecutionTime: event.target.value })}
        className="h-10 w-36 rounded-md border border-gray-600 bg-gray-900 px-3 text-gray-100 disabled:opacity-60"
      />
      <span className="text-xs text-gray-400">Uses the church timezone. If that local time does not exist on a transition date, the preview asks you to choose another time.</span>
    </label>
  </div>
);

const UpcomingServiceReminderSummary = ({ summary }: {
  summary?: NonNullable<SchedulingAutomationResponse["upcomingServiceReminderSummary"]>;
}) => summary ? (
  <p className="mt-3 text-xs leading-5 text-gray-400" aria-label="Upcoming service reminder activity">
    Past and next {summary.windowDays} days: {summary.queuedMessageCount} queued messages for {summary.queuedRecipientCount} recipients
    ({summary.queuedAssignmentCount} positions); provider accepted {summary.providerAcceptedMessageCount} messages
    ({summary.providerAcceptedAssignmentCount} positions); {summary.suppressedMessageCount} suppressed or skipped messages
    ({summary.suppressedAssignmentCount} positions); {summary.retryableMessageCount} retryable; {summary.uncertainMessageCount} need review.
    {summary.nextDueAt ? ` Next due ${new Date(summary.nextDueAt).toLocaleString()}.` : " No reminders are queued."}
    {summary.commonReasons.length ? ` Common reasons: ${summary.commonReasons.map((row) => `${row.reason} (${row.count})`).join("; ")}.` : ""}
    {summary.truncated ? " Activity is capped at 500 actions." : " Provider acceptance does not confirm inbox delivery."}
  </p>
) : null;

const PublishedScheduleSmsReadiness = ({ data }: { data: SchedulingAutomationResponse }) => (
  <div className="mt-2 text-xs leading-5 text-gray-400" aria-label="Automatic SMS readiness">
    <p>Church authorization: {data.defaults.automaticSmsDeliveryEnabled && data.defaults.automaticSmsDeliveryAuthorizedBy ? "Authorized" : "Not authorized."}</p>
    <p>Church SMS messaging: {data.smsMessagingReady ? "Ready" : data.smsMessagingReadinessMessage || "Not ready."}</p>
    <p>Automatic SMS delivery: {data.smsServerGateEnabled ? "Server gate enabled" : data.smsServerGateReadinessMessage || "Server gate off."}</p>
  </div>
);

const Timeline = ({ plan, serviceTimeZone, onAuthorizeCatchUp, onAuthorizePreparation, catchUpActionId = "" }: {
  plan: PlannedCycle;
  serviceTimeZone: string | null;
  onAuthorizeCatchUp?: (action: SchedulingCycleAction) => void;
  onAuthorizePreparation?: (action: SchedulingCycleAction) => void;
  catchUpActionId?: string;
}) => (
  <ol aria-label="Scheduling timeline" className="space-y-2">
    {plan.actions.map((action) => (
      <li key={action.actionId} className="flex min-w-0 items-start justify-between gap-3 rounded-lg border border-gray-700/80 bg-gray-950/30 px-3 py-2">
        <div className="min-w-0">
          <p className="font-medium text-gray-100">{action.actionType === "manual_review_and_publish"
            ? "Manual — review and publish"
            : actionTitles[action.actionType] || action.actionType}</p>
          {action.localDate ? (
            <p className="text-sm text-gray-300">
              {action.actionType === "availability_response_deadline"
                ? `Respond through ${formatPlainDate(action.localDate, true)} (${serviceTimeZone || "church time"})`
                : `${formatPlainDate(action.localDate, true)} at ${action.localTime || "09:00"} ${serviceTimeZone || "church time"}`}
            </p>
          ) : (
            <p className="text-sm text-gray-300">Leader decision; publication is never automatic.</p>
          )}
          {["assignment_confirmation_follow_up", "upcoming_service_reminder"].includes(action.actionType) && action.result ? (() => {
            const result = action.result || {};
            const emailAccepted = Number(result.emailAcceptedCount ?? Math.max(0,
              Number(result.acceptedCount || 0) - Number(result.smsAcceptedCount || 0)));
            const emailPending = Number(result.emailPendingCount || result.emailRetryableFailureCount || 0);
            const smsAccepted = Number(result.smsAcceptedCount || 0);
            const smsPending = Number(result.smsPendingCount || result.smsRetryableFailureCount || 0);
            const details = [
              ...(action.selectedChannels?.email !== false
                ? [`Email: ${emailAccepted} accepted, ${emailPending} pending, ${Number(result.emailFailedCount || 0)} failed, ${Number(result.emailUncertainCount || result.emailReviewRequiredCount || 0)} need review`] : []),
              ...(action.selectedChannels?.sms === true
                ? [`SMS: ${smsAccepted} accepted, ${smsPending} pending, ${Number(result.smsFailedCount || 0)} failed, ${Number(result.smsUncertainCount || result.smsReviewRequiredCount || 0)} need review`] : []),
              ...(Number(result.suppressedAssignmentCount || 0)
                ? [`${Number(result.suppressedAssignmentCount)} positions skipped after recheck`] : []),
            ];
            return <p className="mt-1 text-xs text-gray-400">{details.join(" · ")}</p>;
          })() : null}
          {["availability_email_delivery", "availability_follow_up", "leader_summary", "draft_ready_notification"].includes(action.actionType) && action.result ? (() => {
            const result = action.result || {};
            const accepted = Number(result.acceptedCount || 0);
            const eligible = Number(result.emailEligibleCount || 0);
            const withoutEmail = Number(result.noEmailContactCount || 0);
            const details = [
              ...(action.actionType === "availability_follow_up" && Number(result.recipientCount || 0)
                ? [`${Number(result.recipientCount)} nonresponders checked`] : []),
              ...(action.actionType === "leader_summary" && Number(result.volunteersRequested || 0)
                ? [`${Number(result.responsesReceived || 0)} of ${Number(result.volunteersRequested)} volunteers responded, ${Number(result.responsesOutstanding || 0)} outstanding`] : []),
              ...(eligible || accepted ? [`${accepted} accepted by provider`] : []),
              ...(Number(result.failedCount || 0) ? [`${Number(result.failedCount)} failed`] : []),
              ...(Number(result.pendingCount || 0) + Number(result.retryableFailureCount || 0)
                ? [`${Number(result.pendingCount || 0) + Number(result.retryableFailureCount || 0)} pending or retrying`] : []),
              ...(Number(result.uncertainCount || 0) ? [`${Number(result.uncertainCount)} need review`] : []),
              ...(Number(result.suppressedCount || 0) ? [`${Number(result.suppressedCount)} suppressed after recheck`] : []),
              ...(withoutEmail ? [`${withoutEmail} without eligible email`] : []),
              ...(Number(result.preferenceSkippedCount || 0)
                ? [`${Number(result.preferenceSkippedCount)} skipped by preference or account status`] : []),
              ...(Number(result.smsEligibleCount || 0) || Number(result.smsAcceptedCount || 0)
                ? [`SMS: ${Number(result.smsAcceptedCount || 0)} accepted, ${Number(result.smsPendingCount || 0)} pending, ${Number(result.smsRetryableFailureCount || 0)} retrying, ${Number(result.smsUncertainCount || 0) + Number(result.smsReviewRequiredCount || 0)} need review`] : []),
              ...(Number(result.smsExcludedCount || 0) ? [`${Number(result.smsExcludedCount)} SMS recipients excluded`] : []),
            ];
            if (details.length) return <p className="mt-1 text-xs text-gray-400">{details.join(", ")}</p>;
            return action.lastError ? <p className="mt-1 text-xs text-amber-200">{action.lastError}</p> : null;
          })() : null}
          {action.requiresCatchUpAuthorization && canAuthorizeHistoricalEmail(action) ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <p className="text-xs text-amber-200">This notification predates email activation and needs one-time administrator authorization.</p>
              {onAuthorizeCatchUp ? (
                <Button variant="tertiary" isLoading={catchUpActionId === action.actionId}
                  disabled={Boolean(catchUpActionId)} onClick={() => onAuthorizeCatchUp(action)}>
                  Authorize catch-up
                </Button>
              ) : null}
            </div>
          ) : null}
          {action.actionType === "prepare_schedule_draft" && action.requiresPreparationAuthorization ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <p className="text-xs text-amber-200">This cycle predates the current preparation setting or has already started. An administrator must authorize this cycle once.</p>
              {onAuthorizePreparation ? (
                <Button variant="tertiary" isLoading={catchUpActionId === action.actionId}
                  disabled={Boolean(catchUpActionId)} onClick={() => onAuthorizePreparation(action)}>
                  Authorize preparation
                </Button>
              ) : null}
            </div>
          ) : null}
          {action.actionType === "prepare_schedule_draft" && action.result ? (() => {
            const result = action.result || {};
            const scheduleId = String(action.relatedScheduleId || result.scheduleId || "");
            return <div className="mt-1 text-xs text-gray-400">
              <p>{Number(result.serviceOccurrencesConsidered || 0)} service occurrences · {Number(result.filledPositions || 0)} of {Number(result.requiredPositions || 0)} positions filled · {Number(result.unfilledPositions || 0)} remaining</p>
              {Number(result.preservedAssignments || 0) ? <p>{Number(result.preservedAssignments)} existing assignments preserved</p> : null}
              {scheduleId ? <Link className="mt-1 inline-block font-medium text-cyan-300 underline"
                to={`/teams-and-services/schedules?teamId=${encodeURIComponent(action.teamId)}&scheduleId=${encodeURIComponent(scheduleId)}`}>
                Review {periodName(action.periodId).toLowerCase()} draft
              </Link> : null}
            </div>;
          })() : null}
        </div>
        <span className="shrink-0 rounded-full bg-gray-800 px-2 py-1 text-xs text-gray-300">
          {action.requiresPreparationAuthorization || (action.requiresCatchUpAuthorization && canAuthorizeHistoricalEmail(action)) ? "Waiting for authorization" : action.state === "manual" ? "Manual" : action.state === "completed"
            ? ["availability_email_delivery", "availability_follow_up", "leader_summary", "draft_ready_notification",
              "assignment_confirmation_follow_up", "upcoming_service_reminder"].includes(action.actionType)
              ? Number(action.result?.uncertainCount || 0) + Number(action.result?.emailUncertainCount || 0) + Number(action.result?.emailReviewRequiredCount || 0) + Number(action.result?.smsUncertainCount || 0) + Number(action.result?.smsReviewRequiredCount || 0) > 0 ? "Needs review"
                : Number(action.result?.failedCount || 0) + Number(action.result?.smsFailedCount || 0) + Number(action.result?.emailFailedCount || 0) > 0 ? "Completed with failures"
                  : Number(action.result?.acceptedCount || 0) + Number(action.result?.smsAcceptedCount || 0) > 0 ? "Accepted by provider" : "Completed"
              : action.actionType === "prepare_schedule_draft"
                ? Number(action.result?.unfilledPositions || 0) > 0 ? "Draft ready · review" : "Draft ready"
                : "Completed"
            : action.state === "skipped" ? "Skipped"
              : action.state === "review_required" ? "Needs attention"
                : action.state === "retryable_failure" ? "Retry pending"
                  : action.state === "claimed" ? "In progress"
                    : ["availability_email_delivery", "availability_follow_up", "leader_summary", "draft_ready_notification"].includes(action.actionType)
                      ? action.enabled ? "Pending delivery" : "Waiting"
                      : action.state === "planned" ? "Upcoming"
                        : !action.enabled ? "Waiting" : "Upcoming"}
        </span>
      </li>
    ))}
  </ol>
);

export const SchedulingAutomationPanel = ({
  churchId,
  teamId,
  teamName,
  periodId,
  existingScheduleStatus,
  serviceTimeZone,
  canManageTeam,
  canManageDefaults,
}: {
  churchId: string;
  teamId: string;
  teamName: string;
  periodId: string;
  existingScheduleStatus: string;
  serviceTimeZone: string;
  canManageTeam: boolean;
  canManageDefaults: boolean;
}) => {
  const [data, setData] = useState<SchedulingAutomationResponse | null>(null);
  const [dataOwnerKey, setDataOwnerKey] = useState("");
  const [defaultsDraft, setDefaultsDraft] = useState<SchedulingAutomationSettings | null>(null);
  const [overrideMode, setOverrideMode] = useState<OverrideMode>("inherit");
  const [draftPreparationMode, setDraftPreparationMode] = useState<DraftPreparationMode>("inherit");
  const [publishedChannelSetting, setPublishedChannelSetting] = useState<PublishedChannelSetting>("inherit");
  const [requestChannelDefaultDraft, setRequestChannelDefaultDraft] = useState<Exclude<PublishedChannelSetting, "inherit">>("off");
  const [followUpChannelDefaultDraft, setFollowUpChannelDefaultDraft] = useState<Exclude<PublishedChannelSetting, "inherit">>("off");
  const [requestTeamChannelSetting, setRequestTeamChannelSetting] = useState<PublishedChannelSetting>("inherit");
  const [followUpTeamChannelSetting, setFollowUpTeamChannelSetting] = useState<PublishedChannelSetting>("inherit");
  const [confirmationFollowUpsMode, setConfirmationFollowUpsMode] = useState<ConfirmationFollowUpsMode>("inherit");
  const [confirmationFollowUpChannelDefaultDraft, setConfirmationFollowUpChannelDefaultDraft] = useState<NotificationChannel>("off");
  const [confirmationFollowUpTeamChannelSetting, setConfirmationFollowUpTeamChannelSetting] = useState<PublishedChannelSetting>("inherit");
  const [confirmationFollowUpAfterDays, setConfirmationFollowUpAfterDays] = useState(3);
  const [upcomingServiceRemindersMode, setUpcomingServiceRemindersMode] = useState<UpcomingServiceRemindersMode>("inherit");
  const [upcomingServiceReminderChannelDefaultDraft, setUpcomingServiceReminderChannelDefaultDraft] = useState<NotificationChannel>("off");
  const [upcomingServiceReminderTeamChannelSetting, setUpcomingServiceReminderTeamChannelSetting] = useState<PublishedChannelSetting>("inherit");
  const [upcomingServiceReminderAfterDays, setUpcomingServiceReminderAfterDays] = useState(7);
  const [overrideDraft, setOverrideDraft] = useState<SchedulingAutomationSettings | null>(null);
  const [preview, setPreview] = useState<PlannedCycle | null>(null);
  const [loading, setLoading] = useState(false);
  const [cycleLoading, setCycleLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [activationSaving, setActivationSaving] = useState(false);
  const [emailDeliverySaving, setEmailDeliverySaving] = useState(false);
  const [draftPreparationSaving, setDraftPreparationSaving] = useState(false);
  const [publishedNotificationsSaving, setPublishedNotificationsSaving] = useState(false);
  const [confirmationFollowUpsSaving, setConfirmationFollowUpsSaving] = useState(false);
  const [upcomingServiceRemindersSaving, setUpcomingServiceRemindersSaving] = useState(false);
  const [catchUpActionId, setCatchUpActionId] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [scope, setScope] = useState<SettingsScope>(canManageDefaults ? "church" : "team");
  const [snapshot, setSnapshot] = useState<SchedulingCycleRecord | null>(null);
  const [savedActions, setSavedActions] = useState<SchedulingCycleAction[]>([]);
  const ownerKey = JSON.stringify([churchId, teamId]);
  const ownerKeyRef = useRef(ownerKey);
  ownerKeyRef.current = ownerKey;
  const settingsRequestRef = useRef(0);
  const cycleRequestRef = useRef(0);
  const previewRequestRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++settingsRequestRef.current;
    const requestedOwner = JSON.stringify([churchId, teamId]);
    setLoading(true);
    setSaveError("");
    try {
      const result = await getSchedulingAutomation(churchId, { teamId });
      if (requestId !== settingsRequestRef.current || ownerKeyRef.current !== requestedOwner) return;
      setData(result);
      setDataOwnerKey(requestedOwner);
      if (result.defaults.settings) setDefaultsDraft(cloneSettings(result.defaults.settings));
      const mode = result.override?.mode || "inherit";
      setOverrideMode(mode);
      setDraftPreparationMode(result.override?.automaticDraftPreparationMode || "inherit");
      setPublishedChannelSetting(result.override?.publishedScheduleNotificationChannelMode === "override"
        ? result.override.publishedScheduleNotificationChannel || "off"
        : result.override?.automaticPublishedScheduleNotificationsMode === "disabled" ? "off" : "inherit");
      setRequestChannelDefaultDraft((result.defaults.availabilityRequestNotificationChannel ||
        (result.defaults.availabilityEmailDeliveryEnabled ? "email" : "off")) as Exclude<PublishedChannelSetting, "inherit">);
      setFollowUpChannelDefaultDraft((result.defaults.availabilityFollowUpNotificationChannel ||
        (result.defaults.availabilityEmailDeliveryEnabled ? "email" : "off")) as Exclude<PublishedChannelSetting, "inherit">);
      setRequestTeamChannelSetting(result.override?.availabilityRequestNotificationChannelMode === "override"
        ? result.override.availabilityRequestNotificationChannel || "off" : "inherit");
      setFollowUpTeamChannelSetting(result.override?.availabilityFollowUpNotificationChannelMode === "override"
        ? result.override.availabilityFollowUpNotificationChannel || "off" : "inherit");
      setConfirmationFollowUpsMode(result.override?.automaticAssignmentConfirmationFollowUpsMode || "inherit");
      setConfirmationFollowUpChannelDefaultDraft((result.defaults.assignmentConfirmationFollowUpNotificationChannel ||
        (result.defaults.automaticAssignmentConfirmationFollowUpsEnabled ? "email" : "off")) as NotificationChannel);
      setConfirmationFollowUpTeamChannelSetting(result.override?.assignmentConfirmationFollowUpNotificationChannelMode === "override"
        ? result.override.assignmentConfirmationFollowUpNotificationChannel || "off" : "inherit");
      setConfirmationFollowUpAfterDays(Number(result.override?.automaticAssignmentConfirmationFollowUpAfterDays ||
        result.defaults.settings?.assignmentConfirmationFollowUpAfterDays || 3));
      setUpcomingServiceRemindersMode(result.override?.automaticUpcomingServiceRemindersMode || "inherit");
      setUpcomingServiceReminderChannelDefaultDraft((result.defaults.upcomingServiceReminderNotificationChannel ||
        (result.defaults.automaticUpcomingServiceRemindersEnabled ? "email" : "off")) as NotificationChannel);
      setUpcomingServiceReminderTeamChannelSetting(result.override?.upcomingServiceReminderNotificationChannelMode === "override"
        ? result.override.upcomingServiceReminderNotificationChannel || "off" : "inherit");
      setUpcomingServiceReminderAfterDays(Number(result.override?.automaticUpcomingServiceReminderAfterDays ||
        result.defaults.settings?.upcomingServiceReminderAfterDays || 7));
      setOverrideDraft(cloneSettings(result.override?.settings || result.defaults.settings!));
    } catch (error) {
      if (requestId === settingsRequestRef.current && ownerKeyRef.current === requestedOwner) {
        setSaveError(error instanceof Error ? error.message : "Could not load scheduling settings.");
      }
    } finally {
      if (requestId === settingsRequestRef.current && ownerKeyRef.current === requestedOwner) setLoading(false);
    }
  }, [churchId, teamId]);

  useEffect(() => {
    setData(null);
    setDataOwnerKey("");
    setDefaultsDraft(null);
    setOverrideDraft(null);
    setOverrideMode("inherit");
    setDraftPreparationMode("inherit");
    setPublishedChannelSetting("inherit");
    setRequestChannelDefaultDraft("off");
    setFollowUpChannelDefaultDraft("off");
    setRequestTeamChannelSetting("inherit");
    setFollowUpTeamChannelSetting("inherit");
    setUpcomingServiceRemindersMode("inherit");
    setUpcomingServiceReminderAfterDays(7);
    setUpcomingServiceReminderChannelDefaultDraft("off");
    setUpcomingServiceReminderTeamChannelSetting("inherit");
    setConfirmationFollowUpsMode("inherit");
    setConfirmationFollowUpAfterDays(3);
    setConfirmationFollowUpChannelDefaultDraft("off");
    setConfirmationFollowUpTeamChannelSetting("inherit");
    setSnapshot(null);
    setSavedActions([]);
    setPreview(null);
    setSaveError("");
    setPreviewError("");
    setCatchUpActionId("");
    settingsRequestRef.current += 1;
    cycleRequestRef.current += 1;
    previewRequestRef.current += 1;
    setLoading(false);
  }, [ownerKey]);

  useEffect(() => {
    if (!isOpen || !teamId || dataOwnerKey === ownerKey) return undefined;
    void load();
    return () => { settingsRequestRef.current += 1; };
  }, [dataOwnerKey, isOpen, load, ownerKey, teamId]);

  useEffect(() => {
    if (!isOpen || !teamId) return undefined;
    const requestId = ++cycleRequestRef.current;
    const requestedOwner = ownerKey;
    setCycleLoading(true);
    setCatchUpActionId("");
    setSnapshot(null);
    setSavedActions([]);
    void getSchedulingCycle(churchId, teamId, periodId).then((result) => {
      if (requestId !== cycleRequestRef.current || ownerKeyRef.current !== requestedOwner) return;
      setSnapshot(result.savedCycle || null);
      setSavedActions(result.savedActions || []);
    }).catch((error: unknown) => {
      if (requestId === cycleRequestRef.current && ownerKeyRef.current === requestedOwner) {
        setSaveError(error instanceof Error ? error.message : "Could not load this scheduling cycle.");
      }
    }).finally(() => {
      if (requestId === cycleRequestRef.current && ownerKeyRef.current === requestedOwner) setCycleLoading(false);
    });
    return () => { cycleRequestRef.current += 1; };
  }, [churchId, isOpen, ownerKey, periodId, teamId]);

  const currentData = dataOwnerKey === ownerKey ? data : null;

  const effectiveForDraft = useMemo(() => {
    if (scope === "church" && defaultsDraft) return defaultsDraft;
    if (overrideMode === "customize" && overrideDraft) return overrideDraft;
    return defaultsDraft || currentData?.effective.settings || null;
  }, [currentData?.effective.settings, defaultsDraft, overrideDraft, overrideMode, scope]);

  const isDirty = useMemo(() => {
    if (!currentData) return false;
    const defaultsDirty = canManageDefaults && defaultsDraft &&
      JSON.stringify(defaultsDraft) !== JSON.stringify(currentData.defaults.settings);
    const defaultsChannelsDirty = requestChannelDefaultDraft !== (currentData.defaults.availabilityRequestNotificationChannel ||
      (currentData.defaults.availabilityEmailDeliveryEnabled ? "email" : "off")) ||
      followUpChannelDefaultDraft !== (currentData.defaults.availabilityFollowUpNotificationChannel ||
        (currentData.defaults.availabilityEmailDeliveryEnabled ? "email" : "off")) ||
      confirmationFollowUpChannelDefaultDraft !== (currentData.defaults.assignmentConfirmationFollowUpNotificationChannel ||
        (currentData.defaults.automaticAssignmentConfirmationFollowUpsEnabled ? "email" : "off")) ||
      upcomingServiceReminderChannelDefaultDraft !== (currentData.defaults.upcomingServiceReminderNotificationChannel ||
        (currentData.defaults.automaticUpcomingServiceRemindersEnabled ? "email" : "off"));
    const originalMode = currentData.override?.mode || "inherit";
    const originalDraftPreparationMode = currentData.override?.automaticDraftPreparationMode || "inherit";
    const originalPublishedChannelSetting: PublishedChannelSetting = currentData.override?.publishedScheduleNotificationChannelMode === "override"
      ? currentData.override.publishedScheduleNotificationChannel || "off"
      : currentData.override?.automaticPublishedScheduleNotificationsMode === "disabled" ? "off" : "inherit";
    const originalRequestTeamChannel: PublishedChannelSetting = currentData.override?.availabilityRequestNotificationChannelMode === "override"
      ? currentData.override.availabilityRequestNotificationChannel || "off" : "inherit";
    const originalFollowUpTeamChannel: PublishedChannelSetting = currentData.override?.availabilityFollowUpNotificationChannelMode === "override"
      ? currentData.override.availabilityFollowUpNotificationChannel || "off" : "inherit";
    const originalConfirmationTeamChannel: PublishedChannelSetting = currentData.override?.assignmentConfirmationFollowUpNotificationChannelMode === "override"
      ? currentData.override.assignmentConfirmationFollowUpNotificationChannel || "off" : "inherit";
    const originalReminderTeamChannel: PublishedChannelSetting = currentData.override?.upcomingServiceReminderNotificationChannelMode === "override"
      ? currentData.override.upcomingServiceReminderNotificationChannel || "off" : "inherit";
    const originalConfirmationMode = currentData.override?.automaticAssignmentConfirmationFollowUpsMode || "inherit";
    const originalConfirmationDays = Number(currentData.override?.automaticAssignmentConfirmationFollowUpAfterDays ||
      currentData.defaults.settings?.assignmentConfirmationFollowUpAfterDays || 3);
    const originalReminderMode = currentData.override?.automaticUpcomingServiceRemindersMode || "inherit";
    const originalReminderDays = Number(currentData.override?.automaticUpcomingServiceReminderAfterDays ||
      currentData.defaults.settings?.upcomingServiceReminderAfterDays || 7);
    const overrideDirty = overrideMode !== originalMode || draftPreparationMode !== originalDraftPreparationMode ||
      publishedChannelSetting !== originalPublishedChannelSetting ||
      requestTeamChannelSetting !== originalRequestTeamChannel ||
      followUpTeamChannelSetting !== originalFollowUpTeamChannel ||
      confirmationFollowUpTeamChannelSetting !== originalConfirmationTeamChannel ||
      upcomingServiceReminderTeamChannelSetting !== originalReminderTeamChannel ||
      confirmationFollowUpsMode !== originalConfirmationMode ||
      (confirmationFollowUpsMode === "customize" && confirmationFollowUpAfterDays !== originalConfirmationDays) ||
      upcomingServiceRemindersMode !== originalReminderMode ||
      (upcomingServiceRemindersMode === "customize" && upcomingServiceReminderAfterDays !== originalReminderDays) || (overrideMode === "customize" &&
      JSON.stringify(overrideDraft) !== JSON.stringify(currentData.override?.settings));
    return Boolean((scope === "church" && (defaultsDirty || defaultsChannelsDirty)) || (scope === "team" && overrideDirty));
  }, [canManageDefaults, confirmationFollowUpAfterDays, confirmationFollowUpsMode, currentData, defaultsDraft,
    confirmationFollowUpChannelDefaultDraft, confirmationFollowUpTeamChannelSetting,
    draftPreparationMode, followUpChannelDefaultDraft, followUpTeamChannelSetting, overrideDraft, overrideMode,
    publishedChannelSetting, requestChannelDefaultDraft, requestTeamChannelSetting, scope,
    upcomingServiceReminderAfterDays, upcomingServiceReminderChannelDefaultDraft, upcomingServiceReminderTeamChannelSetting,
    upcomingServiceRemindersMode]);

  useEffect(() => {
    if (!isOpen || !currentData || !effectiveForDraft) return undefined;
    const requestId = ++previewRequestRef.current;
    setPreview(null);
    let active = true;
    const timeout = window.setTimeout(() => {
      setPreviewError("");
      const body = {
        teamId,
        periodId,
        ...(canManageDefaults && defaultsDraft
          ? { draftDefaults: defaultsDraft }
          : {}),
        ...(scope === "team" ? { draftOverride: {
          mode: overrideMode,
          settings: overrideMode === "customize" ? overrideDraft : null,
        } } : {}),
      };
      void previewSchedulingCycle(churchId, body).then((result) => {
        if (active && requestId === previewRequestRef.current) setPreview({
          cycle: result.preview.cycle,
          actions: result.preview.actions,
          requestTiming: result.preview.requestTiming,
        });
      }).catch((error: unknown) => {
        if (active && requestId === previewRequestRef.current) setPreviewError(error instanceof Error ? error.message : "Could not calculate this timeline.");
      });
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [canManageDefaults, churchId, currentData, defaultsDraft, effectiveForDraft, isOpen, overrideDraft, overrideMode, periodId, scope, teamId]);

  const savedView = useMemo(() => snapshot
    ? cycleFromSaved(snapshot, savedActions)
    : null, [savedActions, snapshot]);

  const authorizeCatchUp = async (action: SchedulingCycleAction) => {
    if (!canManageDefaults || action.requiresCatchUpAuthorization !== true || !canAuthorizeHistoricalEmail(action)) return;
    const requestedOwner = ownerKey;
    const label = actionTitles[action.actionType] || "availability notification";
    if (!window.confirm(`Authorize one catch-up email for “${label}”? It will be sent only if the form, recipient, and current settings still pass their checks.`)) return;
    const requestId = ++cycleRequestRef.current;
    setCatchUpActionId(action.actionId);
    setSaveError("");
    try {
      await authorizeSchedulingEmailCatchUp(churchId, teamId, action.actionId);
      if (requestId !== cycleRequestRef.current || ownerKeyRef.current !== requestedOwner) return;
      const result = await getSchedulingCycle(churchId, teamId, periodId);
      if (requestId !== cycleRequestRef.current || ownerKeyRef.current !== requestedOwner) return;
      setSnapshot(result.savedCycle || null);
      setSavedActions(result.savedActions || []);
    } catch (error) {
      if (requestId === cycleRequestRef.current && ownerKeyRef.current === requestedOwner) {
        setSaveError(error instanceof Error ? error.message : "Could not authorize this catch-up notification.");
      }
    } finally {
      if (requestId === cycleRequestRef.current && ownerKeyRef.current === requestedOwner) setCatchUpActionId("");
    }
  };

  const authorizePreparation = async (action: SchedulingCycleAction) => {
    if (!canManageDefaults || action.actionType !== "prepare_schedule_draft" ||
        action.requiresPreparationAuthorization !== true) return;
    const requestedOwner = ownerKey;
    if (!window.confirm(`Authorize preparation for the ${periodName(action.periodId)} ${teamName || "team"} schedule? This may create or update a draft. It will not publish the schedule or send email.`)) return;
    const requestId = ++cycleRequestRef.current;
    setCatchUpActionId(action.actionId);
    setSaveError("");
    try {
      await authorizeSchedulingDraftPreparation(churchId, teamId, action.actionId);
      if (requestId !== cycleRequestRef.current || ownerKeyRef.current !== requestedOwner) return;
      const result = await getSchedulingCycle(churchId, teamId, periodId);
      if (requestId !== cycleRequestRef.current || ownerKeyRef.current !== requestedOwner) return;
      setSnapshot(result.savedCycle || null);
      setSavedActions(result.savedActions || []);
    } catch (error) {
      if (requestId === cycleRequestRef.current && ownerKeyRef.current === requestedOwner) {
        setSaveError(error instanceof Error ? error.message : "Could not authorize this schedule preparation.");
      }
    } finally {
      if (requestId === cycleRequestRef.current && ownerKeyRef.current === requestedOwner) setCatchUpActionId("");
    }
  };

  const save = async () => {
    if (!currentData) return;
    const selectsSms = (value: PublishedChannelSetting) => value === "sms" || value === "both";
    const currentRequestChannel = scope === "church"
      ? currentData.defaults.availabilityRequestNotificationChannel ||
        (currentData.defaults.availabilityEmailDeliveryEnabled ? "email" : "off")
      : currentData.availabilityNotificationChannels?.availabilityRequest || "off";
    const currentFollowUpChannel = scope === "church"
      ? currentData.defaults.availabilityFollowUpNotificationChannel ||
        (currentData.defaults.availabilityEmailDeliveryEnabled ? "email" : "off")
      : currentData.availabilityNotificationChannels?.availabilityFollowUp || "off";
    const currentConfirmationChannel = scope === "church"
      ? currentData.defaults.assignmentConfirmationFollowUpNotificationChannel ||
        (currentData.defaults.automaticAssignmentConfirmationFollowUpsEnabled ? "email" : "off")
      : currentData.assignmentNotificationChannels?.assignmentConfirmationFollowUp || "off";
    const currentReminderChannel = scope === "church"
      ? currentData.defaults.upcomingServiceReminderNotificationChannel ||
        (currentData.defaults.automaticUpcomingServiceRemindersEnabled ? "email" : "off")
      : currentData.assignmentNotificationChannels?.upcomingServiceReminder || "off";
    const selectedConfirmationChannel = scope === "church" ? confirmationFollowUpChannelDefaultDraft
      : confirmationFollowUpTeamChannelSetting === "inherit" ? currentConfirmationChannel : confirmationFollowUpTeamChannelSetting;
    const selectedReminderChannel = scope === "church" ? upcomingServiceReminderChannelDefaultDraft
      : upcomingServiceReminderTeamChannelSetting === "inherit" ? currentReminderChannel : upcomingServiceReminderTeamChannelSetting;
    const willSelectSms = scope === "church"
      ? (selectsSms(requestChannelDefaultDraft) && requestChannelDefaultDraft !== currentRequestChannel) ||
        (selectsSms(followUpChannelDefaultDraft) && followUpChannelDefaultDraft !== currentFollowUpChannel) ||
        (selectsSms(selectedConfirmationChannel) && !selectsSms(currentConfirmationChannel)) ||
        (selectsSms(selectedReminderChannel) && !selectsSms(currentReminderChannel))
      : (selectsSms(requestTeamChannelSetting) && requestTeamChannelSetting !== currentData.override?.availabilityRequestNotificationChannel) ||
        (selectsSms(followUpTeamChannelSetting) && followUpTeamChannelSetting !== currentData.override?.availabilityFollowUpNotificationChannel) ||
        (selectsSms(selectedConfirmationChannel) && !selectsSms(currentConfirmationChannel)) ||
        (selectsSms(selectedReminderChannel) && !selectsSms(currentReminderChannel));
    if (willSelectSms && !window.confirm(
      "Select SMS for eligible scheduling notifications? This does not authorize SMS or send a message. Church administrator authorization, current consent, messaging readiness, and the server gate are still required. Existing accepted communication is not replayed.",
    )) return;
    const requestedOwner = ownerKey;
    setSaving(true);
    setSaveError("");
    try {
      if (scope === "church") {
        if (!canManageDefaults || !defaultsDraft) return;
        await saveChurchSchedulingDefaults(churchId, {
          settings: defaultsDraft,
          revision: currentData.defaults.revision,
          availabilityRequestNotificationChannel: requestChannelDefaultDraft,
          availabilityFollowUpNotificationChannel: followUpChannelDefaultDraft,
          assignmentConfirmationFollowUpNotificationChannel: confirmationFollowUpChannelDefaultDraft,
          upcomingServiceReminderNotificationChannel: upcomingServiceReminderChannelDefaultDraft,
        });
      } else {
        await saveTeamSchedulingOverride(churchId, teamId, {
          mode: overrideMode,
          settings: overrideMode === "customize" ? overrideDraft : null,
          automaticDraftPreparationMode: draftPreparationMode,
          publishedScheduleNotificationChannelMode: publishedChannelSetting === "inherit" ? "inherit" : "override",
          publishedScheduleNotificationChannel: publishedChannelSetting === "inherit" ? null : publishedChannelSetting,
          availabilityRequestNotificationChannelMode: requestTeamChannelSetting === "inherit" ? "inherit" : "override",
          availabilityRequestNotificationChannel: requestTeamChannelSetting === "inherit" ? null : requestTeamChannelSetting,
          availabilityFollowUpNotificationChannelMode: followUpTeamChannelSetting === "inherit" ? "inherit" : "override",
          availabilityFollowUpNotificationChannel: followUpTeamChannelSetting === "inherit" ? null : followUpTeamChannelSetting,
          assignmentConfirmationFollowUpNotificationChannelMode: confirmationFollowUpTeamChannelSetting === "inherit" ? "inherit" : "override",
          assignmentConfirmationFollowUpNotificationChannel: confirmationFollowUpTeamChannelSetting === "inherit" ? null : confirmationFollowUpTeamChannelSetting,
          upcomingServiceReminderNotificationChannelMode: upcomingServiceReminderTeamChannelSetting === "inherit" ? "inherit" : "override",
          upcomingServiceReminderNotificationChannel: upcomingServiceReminderTeamChannelSetting === "inherit" ? null : upcomingServiceReminderTeamChannelSetting,
          automaticAssignmentConfirmationFollowUpsMode: confirmationFollowUpsMode,
          automaticAssignmentConfirmationFollowUpAfterDays: confirmationFollowUpsMode === "customize"
            ? confirmationFollowUpAfterDays : null,
          automaticUpcomingServiceRemindersMode: upcomingServiceRemindersMode,
          automaticUpcomingServiceReminderAfterDays: upcomingServiceRemindersMode === "customize"
            ? upcomingServiceReminderAfterDays : null,
          revision: currentData.override?.revision || 0,
        });
      }
      if (ownerKeyRef.current === requestedOwner) await load();
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Could not save scheduling settings. Your changes are still here.");
    } finally {
      setSaving(false);
    }
  };

  const changeAutomationActivation = async () => {
    if (!currentData || !canManageDefaults) return;
    const enabled = currentData.defaults.availabilityAutomationEnabled !== true;
    if (enabled) {
      const confirmed = window.confirm(
        `Enable church-wide availability automation? The selected cycle timeline above shows the ${teamName || "team"} actions for ${periodName(periodId)}. Automatic form creation and email delivery have separate controls. Continue?`,
      );
      if (!confirmed) return;
    }
    const requestedOwner = ownerKey;
    setActivationSaving(true);
    setSaveError("");
    try {
      const result = await setAvailabilityAutomation(churchId, {
        enabled,
        formCreationEnabled: currentData.defaults.availabilityFormCreationEnabled === true,
        revision: currentData.defaults.revision,
        teamId,
        periodId,
        confirmAlreadyStarted: enabled,
      });
      if (ownerKeyRef.current === requestedOwner) {
        setData((previous) => previous && dataOwnerKey === requestedOwner
          ? { ...previous, defaults: result.defaults }
          : previous);
      }
    } catch (error) {
      if (ownerKeyRef.current === requestedOwner) {
        setSaveError(error instanceof Error ? error.message : "Could not update availability automation.");
      }
    } finally {
      setActivationSaving(false);
    }
  };

  const changeFormCreationActivation = async () => {
    if (!currentData || !canManageDefaults) return;
    const formCreationEnabled = currentData.defaults.availabilityFormCreationEnabled !== true;
    const automationEnabled = currentData.defaults.availabilityAutomationEnabled === true;
    if (formCreationEnabled && automationEnabled && !window.confirm(
      `Enable automatic availability form creation for future eligible cycles? The selected cycle timeline above shows the ${teamName || "team"} actions for ${periodName(periodId)}. Forms and personalized response links may be created. Email delivery remains separately controlled. Continue?`,
    )) return;
    const requestedOwner = ownerKey;
    setActivationSaving(true);
    setSaveError("");
    try {
      const result = await setAvailabilityAutomation(churchId, {
        enabled: automationEnabled,
        formCreationEnabled,
        revision: currentData.defaults.revision,
        teamId,
        periodId,
        confirmAlreadyStarted: formCreationEnabled,
      });
      if (ownerKeyRef.current === requestedOwner) {
        setData((previous) => previous && dataOwnerKey === requestedOwner
          ? { ...previous, defaults: result.defaults }
          : previous);
      }
    } catch (error) {
      if (ownerKeyRef.current === requestedOwner) {
        setSaveError(error instanceof Error ? error.message : "Could not update automatic form creation.");
      }
    } finally {
      setActivationSaving(false);
    }
  };

  const changeEmailDelivery = async () => {
    if (!currentData || !canManageDefaults) return;
    const enabled = currentData.defaults.availabilityEmailDeliveryEnabled !== true;
    if (enabled && !window.confirm(
      `Enable automatic availability email for eligible volunteers at ${teamName || "this church"}? Emails will contain personalized request links. Provider acceptance will be recorded; inbox delivery cannot be confirmed. Continue?`,
    )) return;
    const requestedOwner = ownerKey;
    setEmailDeliverySaving(true);
    setSaveError("");
    try {
      const result = await setAvailabilityEmailDelivery(churchId, {
        enabled,
        revision: currentData.defaults.revision,
        confirmed: enabled,
      });
      if (ownerKeyRef.current === requestedOwner) {
        setData((previous) => previous && dataOwnerKey === requestedOwner
          ? { ...previous, defaults: result.defaults }
          : previous);
      }
    } catch (error) {
      if (ownerKeyRef.current === requestedOwner) {
        setSaveError(error instanceof Error ? error.message : "Could not update automatic availability email.");
      }
    } finally {
      setEmailDeliverySaving(false);
    }
  };

  const changeDraftPreparation = async () => {
    if (!currentData || !canManageDefaults) return;
    const enabled = currentData.defaults.automaticDraftPreparationEnabled !== true;
    if (enabled && !window.confirm(
      `Enable automatic draft preparation for future ${teamName || "team"} schedules? Existing assignments stay in place, and leaders still review and publish. Continue?`,
    )) return;
    const requestedOwner = ownerKey;
    setDraftPreparationSaving(true);
    setSaveError("");
    try {
      const result = await setAutomaticDraftPreparation(churchId, {
        enabled,
        revision: currentData.defaults.revision,
      });
      if (ownerKeyRef.current === requestedOwner) {
        setData((previous) => previous && dataOwnerKey === requestedOwner
          ? { ...previous, defaults: result.defaults }
          : previous);
      }
    } catch (error) {
      if (ownerKeyRef.current === requestedOwner) {
        setSaveError(error instanceof Error ? error.message : "Could not update automatic draft preparation.");
      }
    } finally {
      setDraftPreparationSaving(false);
    }
  };

  const changeAssignmentConfirmationFollowUps = async () => {
    if (!currentData || !canManageDefaults) return;
    const enabled = currentData.defaults.automaticAssignmentConfirmationFollowUpsEnabled !== true;
    if (enabled && !window.confirm(
      `Enable one assignment confirmation follow-up ${Number(currentData.defaults.settings?.assignmentConfirmationFollowUpAfterDays || 3)} calendar days after an eligible initial schedule email or SMS is accepted? The selected channel applies to new eligible deliveries only. Existing deliveries are not caught up. Continue?`,
    )) return;
    const requestedOwner = ownerKey;
    setConfirmationFollowUpsSaving(true);
    setSaveError("");
    try {
      const result = await setAssignmentConfirmationFollowUps(churchId, {
        enabled,
        revision: currentData.defaults.revision,
        confirmed: enabled,
      });
      if (ownerKeyRef.current === requestedOwner) {
        setData((previous) => previous && dataOwnerKey === requestedOwner
          ? { ...previous, defaults: result.defaults }
          : previous);
      }
    } catch (error) {
      if (ownerKeyRef.current === requestedOwner) {
        setSaveError(error instanceof Error ? error.message : "Could not update assignment confirmation follow-ups.");
      }
    } finally {
      setConfirmationFollowUpsSaving(false);
    }
  };

  const changeUpcomingServiceReminders = async () => {
    if (!currentData || !canManageDefaults) return;
    const enabled = currentData.defaults.automaticUpcomingServiceRemindersEnabled !== true;
    if (enabled && !window.confirm(
      `Enable one upcoming service reminder ${Number(currentData.defaults.settings?.upcomingServiceReminderAfterDays || 7)} calendar days before each eligible service? The selected channel applies to current eligible assignments only; related automatic messages are spaced by 24 hours when the service window allows. Late schedules are not caught up. Provider acceptance will be recorded; inbox delivery cannot be confirmed. Continue?`,
    )) return;
    const requestedOwner = ownerKey;
    setUpcomingServiceRemindersSaving(true);
    setSaveError("");
    try {
      const result = await setUpcomingServiceReminders(churchId, {
        enabled,
        revision: currentData.defaults.revision,
        confirmed: enabled,
      });
      if (ownerKeyRef.current === requestedOwner) {
        setData((previous) => previous && dataOwnerKey === requestedOwner
          ? { ...previous, defaults: result.defaults }
          : previous);
      }
    } catch (error) {
      if (ownerKeyRef.current === requestedOwner) {
        setSaveError(error instanceof Error ? error.message : "Could not update upcoming service reminders.");
      }
    } finally {
      setUpcomingServiceRemindersSaving(false);
    }
  };

  const changePublishedScheduleChannel = async (channel: "off" | "email" | "sms" | "both") => {
    if (!currentData || !canManageDefaults) return;
    if (channel !== "off" && !window.confirm(
      "Use " + (channel === "both" ? "email and SMS" : channel) +
      " for eligible volunteers when a leader publishes a schedule? This applies to new publications only and does not catch up schedules already published.",
    )) return;
    const requestedOwner = ownerKey;
    setPublishedNotificationsSaving(true);
    setSaveError("");
    try {
      const result = await setAutomaticPublishedScheduleNotifications(churchId, {
        channel,
        revision: currentData.defaults.revision,
        confirmed: channel !== "off",
      });
      if (ownerKeyRef.current === requestedOwner) {
        setData((previous) => previous && dataOwnerKey === requestedOwner
          ? { ...previous, defaults: result.defaults }
          : previous);
      }
    } catch (error) {
      if (ownerKeyRef.current === requestedOwner) {
        setSaveError(error instanceof Error ? error.message : "Could not update published schedule channels.");
      }
    } finally {
      setPublishedNotificationsSaving(false);
    }
  };

  const changeAutomaticSmsAuthorization = async () => {
    if (!currentData || !canManageDefaults) return;
    const enabled = currentData.defaults.automaticSmsDeliveryEnabled !== true;
    if (enabled && !window.confirm(
      "Authorize automatic SMS for selected published schedule notifications and availability requests or follow-ups when all current consent, messaging, and server checks pass? This does not select SMS for any purpose or send catch-up messages.",
    )) return;
    const requestedOwner = ownerKey;
    setPublishedNotificationsSaving(true);
    setSaveError("");
    try {
      const result = await setAutomaticSmsDeliveryAuthorization(churchId, {
        enabled, revision: currentData.defaults.revision, confirmed: enabled,
      });
      if (ownerKeyRef.current === requestedOwner) {
        setData((previous) => previous && dataOwnerKey === requestedOwner
          ? { ...previous, defaults: result.defaults }
          : previous);
      }
    } catch (error) {
      if (ownerKeyRef.current === requestedOwner) {
        setSaveError(error instanceof Error ? error.message : "Could not update automatic SMS authorization.");
      }
    } finally {
      setPublishedNotificationsSaving(false);
    }
  };

  const isInherit = overrideMode === "inherit";
  const isTeamSettingsEditable = scope === "team" && overrideMode === "customize" && canManageTeam;
  const canEditCurrentSettings = scope === "church" ? canManageDefaults : isTeamSettingsEditable;
  const canSaveCurrentSettings = scope === "church" ? canManageDefaults : canManageTeam;
  const selectedTeamOverride = currentData?.override;
  const churchPublishedChannel = currentData?.defaults.publishedScheduleNotificationChannel ||
    (currentData?.defaults.automaticPublishedScheduleNotificationsEnabled ? "email" : "off");
  const effectivePublishedChannel = publishedChannelSetting === "inherit"
    ? churchPublishedChannel : publishedChannelSetting;
  const effectiveAvailabilityRequestChannel = scope === "church"
    ? requestChannelDefaultDraft
    : requestTeamChannelSetting === "inherit"
      ? currentData?.availabilityNotificationChannels?.availabilityRequest || "off" : requestTeamChannelSetting;
  const effectiveAvailabilityFollowUpChannel = scope === "church"
    ? followUpChannelDefaultDraft
    : followUpTeamChannelSetting === "inherit"
      ? currentData?.availabilityNotificationChannels?.availabilityFollowUp || "off" : followUpTeamChannelSetting;
  const churchConfirmationFollowUpChannel = currentData?.defaults.assignmentConfirmationFollowUpNotificationChannel ||
    (currentData?.defaults.automaticAssignmentConfirmationFollowUpsEnabled ? "email" : "off");
  const effectiveConfirmationFollowUpChannel = scope === "church"
    ? confirmationFollowUpChannelDefaultDraft
    : confirmationFollowUpTeamChannelSetting === "inherit"
      ? currentData?.assignmentNotificationChannels?.assignmentConfirmationFollowUp || churchConfirmationFollowUpChannel
      : confirmationFollowUpTeamChannelSetting;
  const churchUpcomingReminderChannel = currentData?.defaults.upcomingServiceReminderNotificationChannel ||
    (currentData?.defaults.automaticUpcomingServiceRemindersEnabled ? "email" : "off");
  const effectiveUpcomingReminderChannel = scope === "church"
    ? upcomingServiceReminderChannelDefaultDraft
    : upcomingServiceReminderTeamChannelSetting === "inherit"
      ? currentData?.assignmentNotificationChannels?.upcomingServiceReminder || churchUpcomingReminderChannel
      : upcomingServiceReminderTeamChannelSetting;
  const selectionValue = scope;
  if (!teamId) return null;

  return (
    <section aria-labelledby="scheduling-automation-title" className="mt-3 rounded-xl border border-gray-700 bg-gray-900/60 p-3 sm:p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2 id="scheduling-automation-title" className="text-sm font-semibold text-gray-100">Scheduling timeline</h2>
          <p className="mt-1 text-sm text-gray-300">{periodName(periodId)} schedule for {teamName || "this team"}</p>
          <p className="mt-1 text-xs text-gray-400">{existingScheduleStatus}</p>
        </div>
        <Button variant="secondary" onClick={() => setIsOpen(true)}>
          Configure and preview
        </Button>
      </div>
      {saveError && !isOpen ? <p role="alert" className="mt-2 text-sm text-red-300">{saveError}</p> : null}
      {saveError && !isOpen && !data ? (
        <Button variant="tertiary" className="mt-2" onClick={() => void load()}>Retry settings</Button>
      ) : null}

      <Modal
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        title={`Scheduling timeline · ${periodName(periodId)}`}
        description={`Review schedule preparation and availability collection for ${teamName || "this team"}.`}
        size="lg"
        busy={saving}
      >
        {loading || !currentData ? <div>
          {loading ? <p role="status" className="text-sm text-gray-300">Loading scheduling settings…</p> : null}
          {saveError ? <p role="alert" className="mt-2 text-sm text-red-300">{saveError}</p> : null}
          {!loading && saveError ? <Button variant="tertiary" className="mt-2" onClick={() => void load()}>Retry settings</Button> : null}
        </div> : (
          <div className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              {canManageDefaults ? (
                <div className="w-full sm:max-w-sm">
                  <Select
                    label="Settings"
                    value={selectionValue}
                    onChange={(value) => setScope(value === "church" ? "church" : "team")}
                    options={[
                      { label: "Church defaults", value: "church" },
                      { label: "This team", value: "team" },
                    ]}
                  />
                </div>
              ) : null}
              {scope === "team" && canManageTeam ? (
                <div className="w-full sm:max-w-sm">
                  <Select
                    label="Team scheduling settings"
                    value={overrideMode}
                    onChange={(value) => setOverrideMode(value as OverrideMode)}
                    options={[
                      { label: "Inherit church defaults", value: "inherit" },
                      { label: "Customize for this team", value: "customize" },
                      { label: "Disable cycle planning", value: "disabled" },
                    ]}
                  />
                </div>
              ) : null}
              {scope === "team" && canManageTeam ? (
                <div className="w-full sm:max-w-sm">
                  <Select
                    label="Automatic draft preparation"
                    value={draftPreparationMode}
                    onChange={(value) => setDraftPreparationMode(value as DraftPreparationMode)}
                    options={[
                      { label: "Inherit church setting", value: "inherit" },
                      { label: "Disable for this team", value: "disabled" },
                    ]}
                  />
                </div>
              ) : null}
              {scope === "team" && canManageTeam ? (
                <div className="w-full sm:max-w-sm">
                  <Select
                    label="Published schedule notifications"
                    value={publishedChannelSetting}
                    onChange={(value) => setPublishedChannelSetting(value as PublishedChannelSetting)}
                    options={[
                      { label: "Inherit church channel", value: "inherit" },
                      { label: "Off", value: "off" },
                      { label: "Email", value: "email" },
                      { label: "SMS", value: "sms" },
                      { label: "Both", value: "both" },
                    ]}
                  />
                  <p className="mt-1 text-xs text-gray-400">Effective for this team: {effectivePublishedChannel}.</p>
                  {["sms", "both"].includes(effectivePublishedChannel) ? (
                    <PublishedScheduleSmsReadiness data={currentData} />
                  ) : null}
                </div>
              ) : null}
            </div>

            {scope === "church" && canManageDefaults ? (
              <div className="rounded-lg border border-gray-700 bg-gray-950/30 px-3 py-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="font-semibold text-gray-100">Church-wide availability automation</h3>
                    <p className="mt-1 text-sm text-gray-300">
                      {currentData.defaults.availabilityAutomationEnabled
                        ? "Enabled church-wide. Team overrides can narrow this scope, but cannot bypass it."
                        : "Disabled church-wide. Timing settings and previews do not activate processing."}
                    </p>
                    <p className="mt-1 text-xs text-gray-400">Form creation, email delivery, and SMS authorization have separate controls.</p>
                  </div>
                  <Button
                    variant={currentData.defaults.availabilityAutomationEnabled ? "tertiary" : "primary"}
                    onClick={() => void changeAutomationActivation()}
                    isLoading={activationSaving}
                    disabled={saving || activationSaving}
                  >
                    {currentData.defaults.availabilityAutomationEnabled ? "Disable automation" : "Enable automation"}
                  </Button>
                </div>
              </div>
            ) : null}
            {scope === "team" && canManageTeam ? (
              <div className="w-full sm:max-w-sm">
                <Select
                  label="Assignment confirmation follow-ups"
                  value={confirmationFollowUpsMode}
                  onChange={(value) => setConfirmationFollowUpsMode(value as ConfirmationFollowUpsMode)}
                  options={[
                    { label: "Inherit church setting", value: "inherit" },
                    { label: "Customize timing", value: "customize" },
                    { label: "Disable for this team", value: "disabled" },
                  ]}
                />
                <Select
                  label="Assignment follow-up channel"
                  value={confirmationFollowUpTeamChannelSetting}
                  onChange={(value) => setConfirmationFollowUpTeamChannelSetting(value as PublishedChannelSetting)}
                  disabled={saving}
                  options={[
                    { label: "Inherit church channel", value: "inherit" },
                    { label: "Off", value: "off" },
                    { label: "Email", value: "email" },
                    { label: "SMS", value: "sms" },
                    { label: "Both", value: "both" },
                  ]}
                />
                <p className="mt-1 text-xs text-gray-400">Effective for this team: {effectiveConfirmationFollowUpChannel}.</p>
                {["sms", "both"].includes(effectiveConfirmationFollowUpChannel) ? (
                  <PublishedScheduleSmsReadiness data={currentData} />
                ) : null}
                {confirmationFollowUpsMode === "customize" ? (
                  <label className="mt-2 flex items-center gap-2 text-sm text-gray-300">
                    <span>Follow up after</span>
                    <input aria-label="Team assignment confirmation follow-up days" type="number" min={1} max={14}
                      value={confirmationFollowUpAfterDays} disabled={saving}
                      onChange={(event) => setConfirmationFollowUpAfterDays(Number(event.target.value))}
                      className="h-9 w-20 rounded-md border border-gray-600 bg-gray-900 px-2 text-gray-100" />
                    <span>calendar days</span>
                  </label>
                ) : null}
                <UpcomingServiceReminderSummary summary={currentData.upcomingServiceReminderSummary} />
              </div>
            ) : null}
            {scope === "team" && canManageTeam ? (
              <div className="w-full sm:max-w-sm">
                <Select
                  label="Upcoming service reminders"
                  value={upcomingServiceRemindersMode}
                  onChange={(value) => setUpcomingServiceRemindersMode(value as UpcomingServiceRemindersMode)}
                  options={[
                    { label: "Inherit church setting", value: "inherit" },
                    { label: "Customize timing", value: "customize" },
                    { label: "Disable for this team", value: "disabled" },
                  ]}
                />
                <Select
                  label="Upcoming reminder channel"
                  value={upcomingServiceReminderTeamChannelSetting}
                  onChange={(value) => setUpcomingServiceReminderTeamChannelSetting(value as PublishedChannelSetting)}
                  disabled={saving}
                  options={[
                    { label: "Inherit church channel", value: "inherit" },
                    { label: "Off", value: "off" },
                    { label: "Email", value: "email" },
                    { label: "SMS", value: "sms" },
                    { label: "Both", value: "both" },
                  ]}
                />
                <p className="mt-1 text-xs text-gray-400">Effective for this team: {effectiveUpcomingReminderChannel}.</p>
                {["sms", "both"].includes(effectiveUpcomingReminderChannel) ? (
                  <PublishedScheduleSmsReadiness data={currentData} />
                ) : null}
                {upcomingServiceRemindersMode === "customize" ? (
                  <label className="mt-2 flex items-center gap-2 text-sm text-gray-300">
                    <span>Remind volunteers</span>
                    <input aria-label="Team upcoming service reminder days" type="number" min={1} max={14}
                      value={upcomingServiceReminderAfterDays} disabled={saving}
                      onChange={(event) => setUpcomingServiceReminderAfterDays(Number(event.target.value))}
                      className="h-9 w-20 rounded-md border border-gray-600 bg-gray-900 px-2 text-gray-100" />
                    <span>days before service</span>
                  </label>
                ) : null}
              </div>
            ) : null}

            {scope === "church" && canManageDefaults ? (
              <div className="rounded-lg border border-gray-700 bg-gray-950/30 px-3 py-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="font-semibold text-gray-100">Upcoming service reminders</h3>
                    <p className="mt-1 text-sm text-gray-300">
                      {currentData.defaults.automaticUpcomingServiceRemindersEnabled
                        ? "Enabled for eligible upcoming assignments. Existing due times are not sent retroactively."
                        : "Disabled. Volunteers will not receive automatic upcoming service reminders."}
                    </p>
                    <p className="mt-1 text-xs text-gray-400">Uses the lead time above and church timezone. Sends only within the useful service window, with at least 24 hours between related automatic messages when the schedule allows.</p>
                    <Select
                      label="Church upcoming service reminder channel"
                      value={upcomingServiceReminderChannelDefaultDraft}
                      onChange={(value) => setUpcomingServiceReminderChannelDefaultDraft(value as NotificationChannel)}
                      disabled={saving || upcomingServiceRemindersSaving}
                      options={[
                        { label: "Off", value: "off" },
                        { label: "Email", value: "email" },
                        { label: "SMS", value: "sms" },
                        { label: "Both", value: "both" },
                      ]}
                    />
                    <p className="mt-1 text-xs text-gray-400">Applies to eligible assignments and future actions. SMS needs separate church authorization, current consent, messaging readiness, and the server gate.</p>
                    {["sms", "both"].includes(upcomingServiceReminderChannelDefaultDraft) ? (
                      <PublishedScheduleSmsReadiness data={currentData} />
                    ) : null}
                    <label className="mt-2 flex items-center gap-2 text-sm text-gray-300">
                      <span>Remind volunteers</span>
                      <input aria-label="Upcoming service reminder lead days" type="number" min={1} max={14}
                        value={defaultsDraft?.upcomingServiceReminderAfterDays ?? 7}
                        disabled={!defaultsDraft || saving || upcomingServiceRemindersSaving}
                        onChange={(event) => defaultsDraft && setDefaultsDraft({ ...defaultsDraft,
                          upcomingServiceReminderAfterDays: Number(event.target.value) })}
                        className="h-9 w-20 rounded-md border border-gray-600 bg-gray-900 px-2 text-gray-100 disabled:opacity-60" />
                      <span>calendar days before service · default 7</span>
                    </label>
                    {currentData.defaults.automaticUpcomingServiceRemindersActivatedAt ? (
                      <p className="mt-1 text-xs text-gray-400">Active since {new Date(currentData.defaults.automaticUpcomingServiceRemindersActivatedAt).toLocaleString()}.</p>
                    ) : null}
                    <UpcomingServiceReminderSummary summary={currentData.upcomingServiceReminderSummary} />
                  </div>
                  <Button
                    variant={currentData.defaults.automaticUpcomingServiceRemindersEnabled ? "tertiary" : "primary"}
                    onClick={() => void changeUpcomingServiceReminders()}
                    isLoading={upcomingServiceRemindersSaving}
                    disabled={saving || upcomingServiceRemindersSaving || (!currentData.defaults.automaticUpcomingServiceRemindersEnabled &&
                      (!currentData.defaults.availabilityAutomationEnabled ||
                        !hasAuthorizedAssignmentChannel(churchUpcomingReminderChannel, currentData.defaults)))}
                  >
                    {currentData.defaults.automaticUpcomingServiceRemindersEnabled ? "Disable reminders" : "Enable reminders"}
                  </Button>
                </div>
              </div>
            ) : null}

            {scope === "church" && canManageDefaults ? (
              <div className="rounded-lg border border-gray-700 bg-gray-950/30 px-3 py-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="font-semibold text-gray-100">Automatic draft preparation</h3>
                    <p className="mt-1 text-sm text-gray-300">
                      {currentData.defaults.automaticDraftPreparationEnabled
                        ? "Enabled for future eligible cycles. Existing assignments stay in place; publication remains manual."
                        : "Disabled. Availability collection and manual Auto-fill continue independently."}
                    </p>
                    <p className="mt-1 text-xs text-gray-400">Uses the preparation date above and church timezone. Email delivery is separate.</p>
                  </div>
                  <Button variant={currentData.defaults.automaticDraftPreparationEnabled ? "tertiary" : "primary"}
                    onClick={() => void changeDraftPreparation()} isLoading={draftPreparationSaving}
                    disabled={saving || activationSaving || draftPreparationSaving || !currentData.defaults.availabilityAutomationEnabled}>
                    {currentData.defaults.automaticDraftPreparationEnabled ? "Disable draft preparation" : "Enable draft preparation"}
                  </Button>
                </div>
              </div>
            ) : null}

            {scope === "church" && canManageDefaults ? (
              <div className="rounded-lg border border-gray-700 bg-gray-950/30 px-3 py-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="font-semibold text-gray-100">Assignment confirmation follow-ups</h3>
                    <p className="mt-1 text-sm text-gray-300">
                      {currentData.defaults.automaticAssignmentConfirmationFollowUpsEnabled
                        ? "Enabled for eligible new initial assignment receipts. Each unanswered assignment can receive one follow-up."
                        : "Disabled. Volunteers will not receive automatic confirmation follow-ups."}
                    </p>
                    <p className="mt-1 text-xs text-gray-400">Eligible after an initial email or SMS is accepted by the provider, using the church calendar and timezone. Existing deliveries are not caught up.</p>
                    <Select
                      label="Church assignment confirmation follow-up channel"
                      value={confirmationFollowUpChannelDefaultDraft}
                      onChange={(value) => setConfirmationFollowUpChannelDefaultDraft(value as NotificationChannel)}
                      disabled={saving || confirmationFollowUpsSaving}
                      options={[
                        { label: "Off", value: "off" },
                        { label: "Email", value: "email" },
                        { label: "SMS", value: "sms" },
                        { label: "Both", value: "both" },
                      ]}
                    />
                    <p className="mt-1 text-xs text-gray-400">SMS needs separate church authorization, current consent, messaging readiness, and the server gate. Channel changes do not replay accepted communication.</p>
                    {["sms", "both"].includes(confirmationFollowUpChannelDefaultDraft) ? (
                      <PublishedScheduleSmsReadiness data={currentData} />
                    ) : null}
                    <label className="mt-2 flex items-center gap-2 text-sm text-gray-300">
                      <span>Follow up after</span>
                      <input aria-label="Assignment confirmation follow-up days" type="number" min={1} max={14}
                        value={defaultsDraft?.assignmentConfirmationFollowUpAfterDays ?? 3}
                        disabled={!defaultsDraft || saving || confirmationFollowUpsSaving}
                        onChange={(event) => defaultsDraft && setDefaultsDraft({ ...defaultsDraft,
                          assignmentConfirmationFollowUpAfterDays: Number(event.target.value) })}
                        className="h-9 w-20 rounded-md border border-gray-600 bg-gray-900 px-2 text-gray-100 disabled:opacity-60" />
                      <span>calendar days · default 3</span>
                    </label>
                    {currentData.defaults.automaticAssignmentConfirmationFollowUpsActivatedAt ? (
                      <p className="mt-1 text-xs text-gray-400">Active since {new Date(currentData.defaults.automaticAssignmentConfirmationFollowUpsActivatedAt).toLocaleString()}.</p>
                    ) : null}
                  </div>
                  <Button
                    variant={currentData.defaults.automaticAssignmentConfirmationFollowUpsEnabled ? "tertiary" : "primary"}
                    onClick={() => void changeAssignmentConfirmationFollowUps()}
                    isLoading={confirmationFollowUpsSaving}
                    disabled={saving || confirmationFollowUpsSaving || (!currentData.defaults.automaticAssignmentConfirmationFollowUpsEnabled &&
                      (!currentData.defaults.availabilityAutomationEnabled ||
                        !hasAuthorizedAssignmentChannel(churchConfirmationFollowUpChannel, currentData.defaults)))}
                  >
                    {currentData.defaults.automaticAssignmentConfirmationFollowUpsEnabled ? "Disable follow-ups" : "Enable follow-ups"}
                  </Button>
                </div>
              </div>
            ) : null}

            {scope === "church" && canManageDefaults ? (
              <div className="rounded-lg border border-gray-700 bg-gray-950/30 px-3 py-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="w-full sm:max-w-md">
                    <h3 className="font-semibold text-gray-100">Published schedule notifications</h3>
                    <Select
                      label="Church published schedule channel"
                      value={currentData.defaults.publishedScheduleNotificationChannel ||
                        (currentData.defaults.automaticPublishedScheduleNotificationsEnabled ? "email" : "off")}
                      onChange={(value) => void changePublishedScheduleChannel(value as "off" | "email" | "sms" | "both")}
                      disabled={publishedNotificationsSaving}
                      options={[
                        { label: "Off", value: "off" },
                        { label: "Email", value: "email" },
                        { label: "SMS", value: "sms" },
                        { label: "Both", value: "both" },
                      ]}
                    />
                    <p className="mt-2 text-xs text-gray-400">Applies to new leader publications only. Email requires church automation and email delivery authorization. SMS also requires separate church administrator authorization, consent, messaging readiness, and the server gate.</p>
                    {["sms", "both"].includes(currentData.defaults.publishedScheduleNotificationChannel ||
                      (currentData.defaults.automaticPublishedScheduleNotificationsEnabled ? "email" : "off")) ? (
                      <PublishedScheduleSmsReadiness data={currentData} />
                    ) : null}
                  </div>
                  <Button
                    variant={currentData.defaults.automaticSmsDeliveryEnabled ? "tertiary" : "primary"}
                    onClick={() => void changeAutomaticSmsAuthorization()}
                    isLoading={publishedNotificationsSaving}
                    disabled={saving || publishedNotificationsSaving}
                  >
                    {currentData.defaults.automaticSmsDeliveryEnabled ? "Revoke SMS authorization" : "Authorize SMS"}
                  </Button>
                </div>
              </div>
            ) : null}

            {scope === "church" && canManageDefaults ? (
              <div className="rounded-lg border border-gray-700 bg-gray-950/30 px-3 py-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="font-semibold text-gray-100">Automatic availability form creation</h3>
                    <p className="mt-1 text-sm text-gray-300">
                      {currentData.defaults.availabilityFormCreationEnabled
                        ? "Enabled. With church-wide automation active, eligible cycles can create forms and personalized response links."
                        : "Disabled. Existing forms remain available, and no new forms are created automatically."}
                    </p>
                  </div>
                  <Button
                    variant={currentData.defaults.availabilityFormCreationEnabled ? "tertiary" : "primary"}
                    onClick={() => void changeFormCreationActivation()}
                    isLoading={activationSaving}
                    disabled={saving || activationSaving}
                  >
                    {currentData.defaults.availabilityFormCreationEnabled ? "Disable form creation" : "Enable form creation"}
                  </Button>
                </div>
              </div>
            ) : null}

            {scope === "church" && canManageDefaults ? (
              <div className="rounded-lg border border-gray-700 bg-gray-950/30 px-3 py-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h3 className="font-semibold text-gray-100">Automatic availability email</h3>
                    <p className="mt-1 text-sm text-gray-300">
                      {currentData.defaults.availabilityEmailDeliveryEnabled
                        ? "Enabled for eligible volunteers. The processor also requires its server safety gate."
                        : "Disabled. Forms and personalized links can be prepared without sending email."}
                    </p>
                    <p className="mt-1 text-xs text-gray-400">Each volunteer's account email preference applies to email. SMS uses separate church consent and automatic authorization.</p>
                  </div>
                  <Button
                    variant={currentData.defaults.availabilityEmailDeliveryEnabled ? "tertiary" : "primary"}
                    onClick={() => void changeEmailDelivery()}
                    isLoading={emailDeliverySaving}
                    disabled={saving || activationSaving || emailDeliverySaving ||
                      (!currentData.defaults.availabilityEmailDeliveryEnabled && !currentData.defaults.availabilityAutomationEnabled)}
                  >
                    {currentData.defaults.availabilityEmailDeliveryEnabled ? "Disable email delivery" : "Enable email delivery"}
                  </Button>
                </div>
              </div>
            ) : null}

            {(scope === "church" && canManageDefaults) || (scope === "team" && canManageTeam) ? (
              <div className="rounded-lg border border-gray-700 bg-gray-950/30 px-3 py-3">
                <h3 className="font-semibold text-gray-100">Availability request channels</h3>
                <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Select
                    label={scope === "church" ? "Church default · initial request" : "Initial request channel"}
                    value={scope === "church" ? requestChannelDefaultDraft : requestTeamChannelSetting}
                    onChange={(value) => scope === "church"
                      ? setRequestChannelDefaultDraft(value as Exclude<PublishedChannelSetting, "inherit">)
                      : setRequestTeamChannelSetting(value as PublishedChannelSetting)}
                    disabled={saving}
                    options={[
                      ...(scope === "team" ? [{ label: "Inherit church default", value: "inherit" }] : []),
                      { label: "Off", value: "off" },
                      { label: "Email", value: "email" },
                      { label: "SMS", value: "sms" },
                      { label: "Both", value: "both" },
                    ]}
                  />
                  <Select
                    label={scope === "church" ? "Church availability follow-up channel" : "Availability follow-up channel"}
                    value={scope === "church" ? followUpChannelDefaultDraft : followUpTeamChannelSetting}
                    onChange={(value) => scope === "church"
                      ? setFollowUpChannelDefaultDraft(value as Exclude<PublishedChannelSetting, "inherit">)
                      : setFollowUpTeamChannelSetting(value as PublishedChannelSetting)}
                    disabled={saving}
                    options={[
                      ...(scope === "team" ? [{ label: "Inherit church default", value: "inherit" }] : []),
                      { label: "Off", value: "off" },
                      { label: "Email", value: "email" },
                      { label: "SMS", value: "sms" },
                      { label: "Both", value: "both" },
                    ]}
                  />
                </div>
                <p className="mt-2 text-xs text-gray-400">SMS is off for legacy settings unless email delivery was already enabled. Selecting SMS does not authorize it; church administrator authorization, current consent, messaging readiness, and the server gate are still required. Existing accepted communication is not replayed when channels change.</p>
                {([effectiveAvailabilityRequestChannel, effectiveAvailabilityFollowUpChannel]
                  .some((channel) => channel === "sms" || channel === "both")) ? (
                    <PublishedScheduleSmsReadiness data={currentData} />
                  ) : null}
              </div>
            ) : null}

            {scope === "church" && !canManageDefaults ? <p role="alert">Only a church administrator can change church defaults.</p> : null}
            {scope === "team" && isInherit ? (
              <p className="rounded-lg bg-gray-800/70 px-3 py-2 text-sm text-gray-300">This team inherits the church defaults.</p>
            ) : null}
            {scope === "team" && overrideMode === "disabled" ? (
              <p className="rounded-lg bg-gray-800/70 px-3 py-2 text-sm text-gray-300">Cycle planning is disabled for this team. Existing schedules remain available.</p>
            ) : null}
            {scope === "team" && overrideMode === "customize" && selectedTeamOverride?.settings === null ? (
              <p className="text-sm text-gray-300">Customize the schedule timing for {teamName}.</p>
            ) : null}

            {effectiveForDraft ? (
              <SettingsFields
                settings={scope === "church" ? defaultsDraft || effectiveForDraft : overrideMode === "customize"
                  ? overrideDraft || effectiveForDraft
                  : defaultsDraft || effectiveForDraft}
                disabled={!canEditCurrentSettings}
                onChange={(settings) => scope === "church"
                  ? setDefaultsDraft(settings)
                  : setOverrideDraft(settings)}
              />
            ) : null}

            <div className="rounded-lg border border-amber-700/60 bg-amber-950/20 px-3 py-2 text-sm text-amber-100">
              Volunteer responses remain open through the response-deadline date in the church timezone. Review and publication remain manual.
            </div>
            {!savedView && preview?.requestTiming?.eligible === false ? (
              <p role="status" className="text-sm text-amber-200">{preview.requestTiming.reason}</p>
            ) : null}

            {previewError ? <p role="alert" className="text-sm text-red-300">{previewError}</p> : null}
            {saveError ? <p role="alert" className="text-sm text-red-300">{saveError}</p> : null}
            {saveError && !data ? <Button variant="tertiary" onClick={() => void load()}>Retry settings</Button> : null}

            <div className="space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="font-semibold text-gray-100">{savedView ? "Saved cycle timeline" : "Future settings preview"}</h3>
                <p className="text-xs text-gray-400">{serviceTimeZone || "Church timezone unavailable"} · {effectiveForDraft?.localExecutionTime || "09:00"}</p>
              </div>
              {savedView ? <Timeline plan={savedView} serviceTimeZone={serviceTimeZone}
                onAuthorizeCatchUp={canManageDefaults ? (action) => void authorizeCatchUp(action) : undefined}
                onAuthorizePreparation={canManageDefaults ? (action) => void authorizePreparation(action) : undefined}
                catchUpActionId={catchUpActionId} /> : preview ? <Timeline plan={preview} serviceTimeZone={serviceTimeZone} /> : (
                <p role="status" className="text-sm text-gray-400">{cycleLoading ? "Loading saved cycle…" : "Calculating timeline…"}</p>
              )}
              {savedView ? (
                <p className="text-xs text-gray-400">This timeline is saved with its original settings. Changes apply to future cycles.</p>
              ) : null}
              {savedView ? <div className="mt-4 space-y-2 border-t border-gray-700 pt-3">
                <h4 className="font-semibold text-gray-100">Future settings preview</h4>
                {preview ? <Timeline plan={preview} serviceTimeZone={serviceTimeZone} /> : (
                  <p role="status" className="text-sm text-gray-400">Calculating preview with current settings…</p>
                )}
              </div> : null}
            </div>

            <div className="flex flex-wrap justify-end gap-2 border-t border-gray-700 pt-3">
              <Button variant="tertiary" onClick={() => setIsOpen(false)} disabled={saving}>Close</Button>
              {canSaveCurrentSettings && isDirty ? (
                <Button variant="primary" onClick={() => void save()} isLoading={saving}>
                  Save {scope === "church" ? "church defaults" : "team settings"}
                </Button>
              ) : null}
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
};

export default SchedulingAutomationPanel;
