import { canAuthorizeHistoricalEmail } from "../../../../../shared/schedulingAutomationPolicy";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Button from "../../../components/Button/Button";
import Select from "../../../components/Select/Select";
import TeamsNavigationLink from "./TeamsNavigationLink";
import ChurchMessagingStatusPanel from "./ChurchMessagingStatusPanel";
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

const channelLabel = (channel: string | null | undefined) => channel === "email" ? "Email"
  : channel === "sms" ? "Text message"
    : channel === "both" ? "Email and text messages" : "Off";

const isNotificationAction = (action: SchedulingCycleAction) => [
  "availability_email_delivery", "availability_follow_up", "leader_summary", "draft_ready_notification",
  "assignment_confirmation_follow_up", "upcoming_service_reminder",
].includes(action.actionType);

const getTimelineActionStatus = (action: SchedulingCycleAction) => {
  if (action.requiresPreparationAuthorization || (action.requiresCatchUpAuthorization && canAuthorizeHistoricalEmail(action))) return "Needs attention";
  if (action.state === "manual") return "Waiting for leader review";
  if (["skipped", "canceled"].includes(action.state)) return "Skipped";
  if (["review_required", "permanent_failure"].includes(action.state)) return "Needs attention";
  if (action.state === "retryable_failure") return "Waiting to retry";
  if (action.state === "claimed") return "In progress";
  if (action.state === "completed") {
    const result = action.result || {};
    const needsReview = Number(result.failedCount || 0) + Number(result.emailFailedCount || 0) +
      Number(result.smsFailedCount || 0) + Number(result.uncertainCount || 0) +
      Number(result.emailUncertainCount || 0) + Number(result.emailReviewRequiredCount || 0) +
      Number(result.smsUncertainCount || 0) + Number(result.smsReviewRequiredCount || 0);
    if (isNotificationAction(action) && needsReview) return "Needs attention";
    if (action.actionType === "prepare_schedule_draft") return "Waiting for leader review";
    return "Completed";
  }
  if (!action.enabled) return "Disabled";
  if (["planned", "pending"].includes(action.state)) return "Scheduled";
  return "Needs attention";
};
type SchedulingAutomationPresentation = "summary" | "page";

const actionTitles: Record<string, string> = {
  availability_request: "Request availability",
  availability_email_delivery: "Deliver initial availability requests",
  availability_follow_up: "Remind nonresponders",
  leader_summary: "Send leaders a response summary",
  availability_response_deadline: "Availability response deadline",
  prepare_schedule_draft: "Prepare the schedule draft",
  draft_ready_notification: "Notify leaders the draft is ready",
  manual_review_and_publish: "Review and publish",
  assignment_confirmation_follow_up: "Follow up on unanswered assignments",
  upcoming_service_reminder: "Remind volunteers before service",
  published_schedule_assignment_notification: "Notify volunteers after publication",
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

const validateSchedulingTiming = (settings: SchedulingAutomationSettings | null | undefined) => {
  if (!settings) return "";
  const values: Array<[number, number, number, string]> = [
    [settings.preparationDay, 1, 31, "Preparation day"],
    [settings.availabilityRequestLeadDays, 1, 60, "Availability request timing"],
    [settings.followUpAfterDays, 1, 14, "Availability follow-up timing"],
    [settings.leaderSummaryAfterDays, 1, 14, "Leader summary timing"],
    [settings.availabilityResponseLeadDays, 1, 14, "Availability response deadline"],
  ];
  const outOfRange = values.find(([value, min, max]) => !Number.isInteger(value) || value < min || value > max);
  if (outOfRange) return `${outOfRange[3]} must be between ${outOfRange[1]} and ${outOfRange[2]} days.`;
  for (const [value, label] of [
    [settings.assignmentConfirmationFollowUpAfterDays, "Assignment confirmation follow-up timing"],
    [settings.upcomingServiceReminderAfterDays, "Upcoming service reminder timing"],
  ] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value < 1 || value > 14)) {
      return `${label} must be between 1 and 14 days.`;
    }
  }
  const requiredLead = settings.followUpAfterDays + settings.leaderSummaryAfterDays + settings.availabilityResponseLeadDays;
  if (settings.availabilityRequestLeadDays <= requiredLead) {
    return `Request availability at least ${requiredLead + 1} days before preparation so follow-up, leader summary, and the response deadline fit.`;
  }
  return "";
};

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
  validationError,
}: {
  settings: SchedulingAutomationSettings;
  disabled: boolean;
  onChange: (next: SchedulingAutomationSettings) => void;
  validationError?: string;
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
      <span className="text-xs text-gray-400">Requests open {settings.availabilityRequestLeadDays} days before preparation; follow-up follows after {settings.followUpAfterDays} days, then the leader summary after {settings.leaderSummaryAfterDays} more days. Replies close {settings.availabilityResponseLeadDays} days before preparation.</span>
      {validationError ? <span role="alert" className="text-xs text-amber-200">{validationError}</span> : null}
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

const PublishedScheduleSmsReadiness = ({ data, canManageDefaults }: {
  data: SchedulingAutomationResponse;
  canManageDefaults: boolean;
}) => {
  const authorized = data.defaults.automaticSmsDeliveryEnabled === true &&
    Boolean(data.defaults.automaticSmsDeliveryAuthorizedBy);
  const readinessStates = [
    ...(!authorized ? ["administrator authorization required"] : []),
    ...(data.smsMessagingReady === false ? ["text message setup required"]
      : data.smsMessagingReady !== true ? ["readiness could not be confirmed"] : []),
    ...(data.smsServerGateEnabled === false ? ["automatic texting temporarily unavailable"]
      : data.smsServerGateEnabled !== true ? ["delivery availability could not be confirmed"] : []),
    ...(authorized && data.smsMessagingReady === true && data.smsServerGateEnabled === true
      ? ["ready to send text messages"] : []),
  ];
  const smsReadiness = readinessStates.join("; ");
  return (
    <section aria-label="Notification readiness" className="rounded-lg border border-gray-700 bg-gray-950/30 p-3">
      <h3 className="text-sm font-semibold text-gray-100">Messaging readiness</h3>
      <p className="mt-1 text-sm text-gray-300">Automatic email: {data.defaults.availabilityEmailDeliveryEnabled ? "Enabled" : "Off"}. Email preferences are checked for each volunteer.</p>
      <p className="mt-1 text-sm text-gray-300">Text messages: {smsReadiness}.</p>
      <p className="mt-1 text-xs text-gray-400">Selecting text messages does not authorize delivery. Volunteers need current text consent; email and text eligibility are checked in the background.</p>
      {canManageDefaults && !authorized ? (
        <a className="mt-2 inline-block min-h-11 content-center text-sm font-medium text-cyan-300 underline underline-offset-2" href="#automatic-sms-authorization">Review automatic texting authorization</a>
      ) : null}
      {canManageDefaults && authorized && data.smsMessagingReady === false ? (
        <a className="mt-2 inline-block min-h-11 content-center text-sm font-medium text-cyan-300 underline underline-offset-2" href="#text-message-setup-details">Review text message setup</a>
      ) : null}
      {!canManageDefaults && (!authorized || data.smsMessagingReady === false) ? (
        <p className="mt-1 text-xs text-gray-400">Ask a church administrator to review text message setup or authorization.</p>
      ) : null}
    </section>
  );
};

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
                ? [`Text messages: ${smsAccepted} accepted, ${smsPending} pending, ${Number(result.smsFailedCount || 0)} failed, ${Number(result.smsUncertainCount || result.smsReviewRequiredCount || 0)} need review`] : []),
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
                ? [`Text messages: ${Number(result.smsAcceptedCount || 0)} accepted, ${Number(result.smsPendingCount || 0)} pending, ${Number(result.smsRetryableFailureCount || 0)} retrying, ${Number(result.smsUncertainCount || 0) + Number(result.smsReviewRequiredCount || 0)} need review`] : []),
              ...(Number(result.smsExcludedCount || 0) ? [`${Number(result.smsExcludedCount)} text recipients excluded`] : []),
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
          {getTimelineActionStatus(action)}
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
  presentation = "page",
  onUnsavedChangesChange,
  onSavingChange,
  onRequestDiscard,
}: {
  churchId: string;
  teamId: string;
  teamName: string;
  periodId: string;
  existingScheduleStatus: string;
  serviceTimeZone: string;
  canManageTeam: boolean;
  canManageDefaults: boolean;
  presentation?: SchedulingAutomationPresentation;
  onUnsavedChangesChange?: (isDirty: boolean) => void;
  onSavingChange?: (isSaving: boolean) => void;
  onRequestDiscard?: (action: () => void) => void;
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
  const [saveSuccess, setSaveSuccess] = useState("");
  const [textSetupExpanded, setTextSetupExpanded] = useState(false);
  const isOpen = presentation === "page";
  const [scope, setScope] = useState<SettingsScope>(canManageDefaults ? "church" : "team");
  const [snapshot, setSnapshot] = useState<SchedulingCycleRecord | null>(null);
  const [savedActions, setSavedActions] = useState<SchedulingCycleAction[]>([]);
  const [summaryPlan, setSummaryPlan] = useState<PlannedCycle | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState(false);
  const [summaryRetryCount, setSummaryRetryCount] = useState(0);
  const ownerKey = JSON.stringify([churchId, teamId, periodId]);
  const ownerKeyRef = useRef(ownerKey);
  ownerKeyRef.current = ownerKey;
  const settingsRequestRef = useRef(0);
  const cycleRequestRef = useRef(0);
  const previewRequestRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++settingsRequestRef.current;
    const requestedOwner = JSON.stringify([churchId, teamId, periodId]);
    setLoading(true);
    setSaveError("");
    setSaveSuccess("");
    try {
      const result = await getSchedulingAutomation(churchId, { teamId, periodId, includeActivity: false });
      if (requestId !== settingsRequestRef.current || ownerKeyRef.current !== requestedOwner) return;
      setData(result);
      setDataOwnerKey(requestedOwner);
      setSnapshot(result.savedCycle || null);
      setSavedActions(result.savedActions || []);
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
  }, [churchId, periodId, teamId]);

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
    setSaveSuccess("");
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
    if (presentation !== "summary" || !teamId) return undefined;
    let active = true;
    setSummaryPlan(null);
    setSummaryError(false);
    setSummaryLoading(true);
    void getSchedulingAutomation(churchId, { teamId, periodId, includeActivity: false }).then((result) => {
      if (!active) return;
      setSummaryPlan(result.savedCycle ? cycleFromSaved(result.savedCycle, result.savedActions || []) : null);
    }).catch(() => {
      if (active) {
        setSummaryPlan(null);
        setSummaryError(true);
      }
    }).finally(() => {
      if (active) setSummaryLoading(false);
    });
    return () => { active = false; };
  }, [churchId, periodId, presentation, summaryRetryCount, teamId]);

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
    onUnsavedChangesChange?.(isDirty);
  }, [isDirty, onUnsavedChangesChange]);

  useEffect(() => {
    onSavingChange?.(saving || activationSaving || emailDeliverySaving || draftPreparationSaving ||
      publishedNotificationsSaving || confirmationFollowUpsSaving || upcomingServiceRemindersSaving || Boolean(catchUpActionId));
  }, [activationSaving, catchUpActionId, confirmationFollowUpsSaving, draftPreparationSaving,
    emailDeliverySaving, onSavingChange, publishedNotificationsSaving, saving, upcomingServiceRemindersSaving]);

  useEffect(() => {
    if (!isOpen || !currentData || !effectiveForDraft) return undefined;
    const validationError = validateSchedulingTiming(effectiveForDraft);
    if (validationError) {
      setPreview(null);
      setPreviewError("");
      return undefined;
    }
    const requestId = ++previewRequestRef.current;
    setPreview(null);
    let active = true;
    const timeout = window.setTimeout(() => {
      setPreviewError("");
      const body = {
        teamId,
        periodId,
        ...(scope === "church" && canManageDefaults && defaultsDraft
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
  const timingValidationError = validateSchedulingTiming(effectiveForDraft);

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
    if (timingValidationError) return;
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
      "Select text messages for eligible scheduling notifications? This does not authorize delivery or send a message. Church administrator authorization, current consent, and messaging readiness are still required. Existing accepted communication is not replayed.",
    )) return;
    const requestedOwner = ownerKey;
    setSaving(true);
    setSaveError("");
    setSaveSuccess("");
    try {
      if (scope === "church") {
        if (!canManageDefaults || !defaultsDraft) return;
        const result = await saveChurchSchedulingDefaults(churchId, {
          settings: defaultsDraft,
          revision: currentData.defaults.revision,
          availabilityRequestNotificationChannel: requestChannelDefaultDraft,
          availabilityFollowUpNotificationChannel: followUpChannelDefaultDraft,
          assignmentConfirmationFollowUpNotificationChannel: confirmationFollowUpChannelDefaultDraft,
          upcomingServiceReminderNotificationChannel: upcomingServiceReminderChannelDefaultDraft,
        });
        if (ownerKeyRef.current === requestedOwner) {
          setData((previous) => previous && dataOwnerKey === requestedOwner
            ? { ...previous, defaults: result.defaults }
            : previous);
          if (result.defaults.settings) setDefaultsDraft(cloneSettings(result.defaults.settings));
          setRequestChannelDefaultDraft((result.defaults.availabilityRequestNotificationChannel || "off") as NotificationChannel);
          setFollowUpChannelDefaultDraft((result.defaults.availabilityFollowUpNotificationChannel || "off") as NotificationChannel);
          setConfirmationFollowUpChannelDefaultDraft((result.defaults.assignmentConfirmationFollowUpNotificationChannel || "off") as NotificationChannel);
          setUpcomingServiceReminderChannelDefaultDraft((result.defaults.upcomingServiceReminderNotificationChannel || "off") as NotificationChannel);
          setSaveSuccess("Changes saved.");
        }
      } else {
        const result = await saveTeamSchedulingOverride(churchId, teamId, {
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
        if (ownerKeyRef.current === requestedOwner) {
          setData((previous) => previous && dataOwnerKey === requestedOwner ? {
            ...previous,
            override: result.override,
            availabilityNotificationChannels: {
              ...previous.availabilityNotificationChannels,
              availabilityRequest: requestTeamChannelSetting === "inherit" ? churchRequestChannel : requestTeamChannelSetting,
              availabilityFollowUp: followUpTeamChannelSetting === "inherit" ? churchFollowUpChannel : followUpTeamChannelSetting,
            },
            assignmentNotificationChannels: {
              ...previous.assignmentNotificationChannels,
              assignmentConfirmationFollowUp: confirmationFollowUpTeamChannelSetting === "inherit"
                ? churchConfirmationFollowUpChannel : confirmationFollowUpTeamChannelSetting,
              upcomingServiceReminder: upcomingServiceReminderTeamChannelSetting === "inherit"
                ? churchUpcomingReminderChannel : upcomingServiceReminderTeamChannelSetting,
            },
          } : previous);
          setOverrideMode(result.override.mode || "inherit");
          setDraftPreparationMode(result.override.automaticDraftPreparationMode || "inherit");
          setPublishedChannelSetting(result.override.publishedScheduleNotificationChannelMode === "override"
            ? result.override.publishedScheduleNotificationChannel || "off"
            : result.override.automaticPublishedScheduleNotificationsMode === "disabled" ? "off" : "inherit");
          setRequestTeamChannelSetting(result.override.availabilityRequestNotificationChannelMode === "override"
            ? result.override.availabilityRequestNotificationChannel || "off" : "inherit");
          setFollowUpTeamChannelSetting(result.override.availabilityFollowUpNotificationChannelMode === "override"
            ? result.override.availabilityFollowUpNotificationChannel || "off" : "inherit");
          setConfirmationFollowUpsMode(result.override.automaticAssignmentConfirmationFollowUpsMode || "inherit");
          setConfirmationFollowUpTeamChannelSetting(result.override.assignmentConfirmationFollowUpNotificationChannelMode === "override"
            ? result.override.assignmentConfirmationFollowUpNotificationChannel || "off" : "inherit");
          setUpcomingServiceRemindersMode(result.override.automaticUpcomingServiceRemindersMode || "inherit");
          setUpcomingServiceReminderTeamChannelSetting(result.override.upcomingServiceReminderNotificationChannelMode === "override"
            ? result.override.upcomingServiceReminderNotificationChannel || "off" : "inherit");
          setConfirmationFollowUpAfterDays(Number(result.override.automaticAssignmentConfirmationFollowUpAfterDays || currentData.defaults.settings?.assignmentConfirmationFollowUpAfterDays || 3));
          setUpcomingServiceReminderAfterDays(Number(result.override.automaticUpcomingServiceReminderAfterDays || currentData.defaults.settings?.upcomingServiceReminderAfterDays || 7));
          setOverrideDraft(cloneSettings(result.override.settings || currentData.defaults.settings!));
          setSaveSuccess("Changes saved.");
        }
      }
    } catch (error) {
      if (ownerKeyRef.current === requestedOwner) {
        setSaveError(error instanceof Error ? error.message : "Could not save scheduling settings. Your changes are still here.");
      }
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
      `Enable one assignment confirmation follow-up ${Number(currentData.defaults.settings?.assignmentConfirmationFollowUpAfterDays || 3)} calendar days after an eligible initial schedule message is accepted? The selected channel applies to new eligible deliveries only. Existing deliveries are not caught up. Continue?`,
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
      "Use " + (channel === "both" ? "email and text messages" : channel === "sms" ? "text messages" : "email") +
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
      "Authorize automatic texting for purposes where a leader has selected text messages and all current consent and messaging checks pass? This does not select a channel or send catch-up messages.",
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
  const churchRequestChannel = currentData?.defaults.availabilityRequestNotificationChannel ||
    (currentData?.defaults.availabilityEmailDeliveryEnabled ? "email" : "off");
  const churchFollowUpChannel = currentData?.defaults.availabilityFollowUpNotificationChannel ||
    (currentData?.defaults.availabilityEmailDeliveryEnabled ? "email" : "off");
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
  const changeScope = (nextScope: SettingsScope) => {
    if (nextScope === scope) return;
    const applyScopeChange = () => {
      setScope(nextScope);
      if (isDirty) void load();
    };
    if (isDirty) {
      if (onRequestDiscard) onRequestDiscard(applyScopeChange);
      else if (window.confirm("Discard unsaved scheduling changes and switch settings scopes?")) applyScopeChange();
      return;
    }
    applyScopeChange();
  };
  const settingsContent = (
        <>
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
                    onChange={(value) => changeScope(value === "church" ? "church" : "team")}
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
  { label: `Use church default (prepare by day ${currentData?.defaults.settings?.preparationDay || 24})`, value: "inherit" },
                      { label: "Customize for this team", value: "customize" },
                      { label: "Disable cycle planning", value: "disabled" },
                    ]}
                  />
                  {overrideMode === "inherit" && currentData?.defaults.settings ? (
                    <p className="mt-1 text-xs text-gray-400">Church timing: prepare by day {currentData.defaults.settings.preparationDay}; request availability {currentData.defaults.settings.availabilityRequestLeadDays} days before preparation.</p>
                  ) : null}
                </div>
              ) : null}
              {scope === "team" && canManageTeam ? (
                <div className="w-full sm:max-w-sm">
                  <Select
                    label="Automatic draft preparation"
                    value={draftPreparationMode}
                    onChange={(value) => setDraftPreparationMode(value as DraftPreparationMode)}
                    options={[
                      { label: `Use church default (${currentData?.defaults.automaticDraftPreparationEnabled ? "On" : "Off"})`, value: "inherit" },
                      { label: "Disable for this team", value: "disabled" },
                    ]}
                  />
                  <p className="mt-1 text-xs text-gray-400">{draftPreparationMode === "inherit"
                    ? `This team uses the church setting${currentData?.defaults.automaticDraftPreparationEnabled ? ", which is on." : ", which is off."}`
                    : "Draft preparation is turned off for this team."}</p>
                </div>
              ) : null}
            </div>

            <section id="schedule-automation" aria-labelledby="schedule-automation-heading" className="scroll-mt-20 space-y-2">
              <h2 id="schedule-automation-heading" className="text-base font-semibold text-gray-100">Scheduling automation</h2>
              <p className="text-sm text-gray-300">Choose when availability is collected and draft schedules are prepared. WorshipSync never publishes a schedule automatically.</p>
              {scope === "team" ? (
                <p className="text-sm text-gray-300">
                  {overrideMode === "inherit" ? `${teamName || "This team"} uses church defaults for cycle planning.`
                    : overrideMode === "disabled" ? `Cycle planning is disabled for ${teamName || "this team"}.`
                      : `Cycle timing is customized for ${teamName || "this team"}.`}
                </p>
              ) : null}
            </section>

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
                    <p className="mt-1 text-xs text-gray-400">Form creation, email delivery, and automatic texting authorization have separate controls.</p>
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

            <section id="notification-settings" aria-labelledby="notification-settings-heading" className="scroll-mt-20 space-y-3 border-t border-gray-700 pt-4">
              <div>
                <h2 id="notification-settings-heading" className="text-base font-semibold text-gray-100">Notifications</h2>
                <p className="mt-1 text-sm text-gray-300">Choose which updates volunteers and leaders receive. Recipient eligibility is checked when delivery work runs.</p>
                <p className="mt-1 text-xs text-gray-400">Channel and timing edits save together with Save changes. Turning a notification purpose on or off, and automatic texting authorization, are separate confirmed actions.</p>
              </div>
            </section>
            <PublishedScheduleSmsReadiness data={currentData} canManageDefaults={canManageDefaults} />
            {canManageDefaults ? (
              <details id="text-message-setup-details" className="rounded-lg border border-gray-700 px-3 py-2" onToggle={(event) => setTextSetupExpanded(event.currentTarget.open)}>
                <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium text-gray-200">Text message setup details</summary>
                {textSetupExpanded ? <ChurchMessagingStatusPanel churchId={churchId} /> : null}
              </details>
            ) : null}

            {scope === "team" && canManageTeam ? (
              <div className="w-full sm:max-w-md">
                <Select
                  label="Published schedule notifications"
                  value={publishedChannelSetting}
                  onChange={(value) => setPublishedChannelSetting(value as PublishedChannelSetting)}
                  options={[
                    { label: `Use church default (${channelLabel(churchPublishedChannel)})`, value: "inherit" },
                    { label: "Off", value: "off" },
                    { label: "Email", value: "email" },
                    { label: "Text message", value: "sms" },
                    { label: "Email and text messages", value: "both" },
                  ]}
                />
                <p className="mt-1 text-sm text-gray-300">This team sends {effectivePublishedChannel === "off" ? "no automatic published schedule messages" : channelLabel(effectivePublishedChannel).toLowerCase()}.</p>
              </div>
            ) : null}

            {scope === "team" && canManageTeam ? (
              <div className="w-full sm:max-w-sm">
                <Select
                  label="Assignment confirmation follow-ups"
                  value={confirmationFollowUpsMode}
                  onChange={(value) => setConfirmationFollowUpsMode(value as ConfirmationFollowUpsMode)}
                  options={[
                    { label: `Use church default (${currentData.defaults.automaticAssignmentConfirmationFollowUpsEnabled ? "On" : "Off"})`, value: "inherit" },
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
                    { label: `Use church default (${channelLabel(churchConfirmationFollowUpChannel)})`, value: "inherit" },
                    { label: "Off", value: "off" },
                    { label: "Email", value: "email" },
                    { label: "Text message", value: "sms" },
                    { label: "Email and text messages", value: "both" },
                  ]}
                />
                <p className="mt-1 text-xs text-gray-400">This team sends {effectiveConfirmationFollowUpChannel === "off" ? "no assignment follow-up messages" : channelLabel(effectiveConfirmationFollowUpChannel).toLowerCase()}.</p>
                {confirmationFollowUpsMode === "inherit" ? <p className="text-xs text-gray-400">Using the church timing: {Number(currentData.defaults.settings?.assignmentConfirmationFollowUpAfterDays || 3)} days after the initial assignment message.</p> : null}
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
              </div>
            ) : null}
            {scope === "team" && canManageTeam ? (
              <div className="w-full sm:max-w-sm">
                <Select
                  label="Upcoming service reminders"
                  value={upcomingServiceRemindersMode}
                  onChange={(value) => setUpcomingServiceRemindersMode(value as UpcomingServiceRemindersMode)}
                  options={[
                    { label: `Use church default (${currentData.defaults.automaticUpcomingServiceRemindersEnabled ? "On" : "Off"})`, value: "inherit" },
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
                    { label: `Use church default (${channelLabel(churchUpcomingReminderChannel)})`, value: "inherit" },
                    { label: "Off", value: "off" },
                    { label: "Email", value: "email" },
                    { label: "Text message", value: "sms" },
                    { label: "Email and text messages", value: "both" },
                  ]}
                />
                <p className="mt-1 text-xs text-gray-400">This team sends {effectiveUpcomingReminderChannel === "off" ? "no upcoming service reminders" : channelLabel(effectiveUpcomingReminderChannel).toLowerCase()}.</p>
                {upcomingServiceRemindersMode === "inherit" ? <p className="text-xs text-gray-400">Using the church timing: {Number(currentData.defaults.settings?.upcomingServiceReminderAfterDays || 7)} days before each service.</p> : null}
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
                        { label: "Text message", value: "sms" },
                        { label: "Email and text messages", value: "both" },
                      ]}
                    />
                    <p className="mt-1 text-xs text-gray-400">Remind volunteers about upcoming services they are scheduled to serve at. Text messages need church authorization, current volunteer consent, and available messaging setup.</p>
                    <label className={`mt-2 flex items-center gap-2 text-sm ${currentData.defaults.automaticUpcomingServiceRemindersEnabled ? "text-gray-300" : "text-gray-400"}`}>
                      <span>Send</span>
                      <input aria-label="Upcoming service reminder lead days" type="number" min={1} max={14}
                        value={defaultsDraft?.upcomingServiceReminderAfterDays ?? 7}
                        disabled={!defaultsDraft || saving || upcomingServiceRemindersSaving}
                        onChange={(event) => defaultsDraft && setDefaultsDraft({ ...defaultsDraft,
                          upcomingServiceReminderAfterDays: Number(event.target.value) })}
                        className="h-9 w-20 rounded-md border border-gray-600 bg-gray-900 px-2 text-gray-100 disabled:opacity-60" />
                      <span>days before each service</span>
                    </label>
                    {!currentData.defaults.automaticUpcomingServiceRemindersEnabled ? (
                      <p className="mt-1 text-xs text-gray-400">Saved timing is preserved while reminders are off.</p>
                    ) : null}
                    {currentData.defaults.automaticUpcomingServiceRemindersActivatedAt ? (
                      <p className="mt-1 text-xs text-gray-400">Active since {new Date(currentData.defaults.automaticUpcomingServiceRemindersActivatedAt).toLocaleString()}.</p>
                    ) : null}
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
                    <p className="mt-1 text-xs text-gray-400">One reminder for volunteers who have not accepted or declined, scheduled after the initial assignment message is accepted. Existing deliveries are not caught up.</p>
                    <Select
                      label="Church assignment confirmation follow-up channel"
                      value={confirmationFollowUpChannelDefaultDraft}
                      onChange={(value) => setConfirmationFollowUpChannelDefaultDraft(value as NotificationChannel)}
                      disabled={saving || confirmationFollowUpsSaving}
                      options={[
                        { label: "Off", value: "off" },
                        { label: "Email", value: "email" },
                        { label: "Text message", value: "sms" },
                        { label: "Email and text messages", value: "both" },
                      ]}
                    />
                    <p className="mt-1 text-xs text-gray-400">Remind volunteers who have not accepted or declined an assignment. Text messages need church authorization and current volunteer consent; channel changes never resend accepted communication.</p>
                    <label className={`mt-2 flex items-center gap-2 text-sm ${currentData.defaults.automaticAssignmentConfirmationFollowUpsEnabled ? "text-gray-300" : "text-gray-400"}`}>
                      <span>Send</span>
                      <input aria-label="Assignment confirmation follow-up days" type="number" min={1} max={14}
                        value={defaultsDraft?.assignmentConfirmationFollowUpAfterDays ?? 3}
                        disabled={!defaultsDraft || saving || confirmationFollowUpsSaving}
                        onChange={(event) => defaultsDraft && setDefaultsDraft({ ...defaultsDraft,
                          assignmentConfirmationFollowUpAfterDays: Number(event.target.value) })}
                        className="h-9 w-20 rounded-md border border-gray-600 bg-gray-900 px-2 text-gray-100 disabled:opacity-60" />
                      <span>days after the initial message is accepted</span>
                    </label>
                    {!currentData.defaults.automaticAssignmentConfirmationFollowUpsEnabled ? (
                      <p className="mt-1 text-xs text-gray-400">Saved timing is preserved while follow-ups are off.</p>
                    ) : null}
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
                        { label: "Text message", value: "sms" },
                        { label: "Email and text messages", value: "both" },
                      ]}
                    />
                    <p className="mt-2 text-xs text-gray-400">Notify volunteers after a leader publishes a schedule. This applies to new publications only. Text messages need separate church authorization, current volunteer consent, and available messaging setup.</p>
                  </div>
                  <Button
                    id="automatic-sms-authorization"
                    variant={currentData.defaults.automaticSmsDeliveryEnabled ? "tertiary" : "primary"}
                    onClick={() => void changeAutomaticSmsAuthorization()}
                    isLoading={publishedNotificationsSaving}
                    disabled={saving || publishedNotificationsSaving}
                  >
                    {currentData.defaults.automaticSmsDeliveryEnabled ? "Revoke automatic texting authorization" : "Authorize automatic texting"}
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
                        ? "Enabled for eligible volunteers. Messaging setup and current delivery availability are checked before sending."
                        : "Disabled. Forms and personalized links can be prepared without sending email."}
                    </p>
                    <p className="mt-1 text-xs text-gray-400">Initial availability requests, follow-ups, leader summaries, and draft-ready notices use email preferences and are checked again before delivery.</p>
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
                      ...(scope === "team" ? [{ label: `Use church default (${channelLabel(churchRequestChannel)})`, value: "inherit" }] : []),
                      { label: "Off", value: "off" },
                      { label: "Email", value: "email" },
                      { label: "Text message", value: "sms" },
                      { label: "Email and text messages", value: "both" },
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
                      ...(scope === "team" ? [{ label: `Use church default (${channelLabel(churchFollowUpChannel)})`, value: "inherit" }] : []),
                      { label: "Off", value: "off" },
                      { label: "Email", value: "email" },
                      { label: "Text message", value: "sms" },
                      { label: "Email and text messages", value: "both" },
                    ]}
                  />
                </div>
                <p className="mt-2 text-xs text-gray-400">Initial requests ask volunteers which upcoming services they can serve at. Follow-ups remind people who have not responded; each message checks current eligibility. Selecting text messages does not authorize delivery. Existing accepted communication is not replayed when channels change. Leader summaries and draft-ready notices are email-only.</p>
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
                validationError={timingValidationError}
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

            <section id="scheduling-timeline" aria-labelledby="scheduling-timeline-heading" className="scroll-mt-20 space-y-3 border-t border-gray-700 pt-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="scheduling-timeline-heading" className="text-base font-semibold text-gray-100">Scheduling timeline · {periodName(periodId)}</h2>
                <p className="text-xs text-gray-400">{serviceTimeZone || "Church timezone unavailable"} · {effectiveForDraft?.localExecutionTime || "09:00"}</p>
              </div>
              {savedView ? (
                <div className="space-y-2">
                  <h3 className="font-semibold text-gray-100">Current saved cycle</h3>
                  <Timeline plan={savedView} serviceTimeZone={serviceTimeZone}
                    onAuthorizeCatchUp={canManageDefaults ? (action) => void authorizeCatchUp(action) : undefined}
                    onAuthorizePreparation={canManageDefaults ? (action) => void authorizePreparation(action) : undefined}
                    catchUpActionId={catchUpActionId} />
                  <p className="text-xs text-gray-400">This cycle keeps its original settings and actions. Timing changes do not recalculate it. Delivery readiness and authorization are checked again for work that has not finished.</p>
                </div>
              ) : null}
              <div className="space-y-2 border-t border-gray-700 pt-3">
                <h3 className="font-semibold text-gray-100">{isDirty ? "Unsaved settings preview" : "Settings preview"}</h3>
                <p className="text-sm text-gray-300">Preview only · nothing is scheduled or changed until the cycle is created. Timing changes apply when a future cycle is created; they do not rewrite the saved cycle above.</p>
                {preview ? <Timeline plan={preview} serviceTimeZone={serviceTimeZone} /> : (
                  <p role="status" className="text-sm text-gray-400">{loading ? "Loading the saved cycle…"
                    : timingValidationError ? "Fix the timing above to preview these settings."
                      : "Calculating preview…"}</p>
                )}
              </div>
            </section>

            <div className="flex flex-wrap justify-end gap-2 border-t border-gray-700 pt-3">
              <TeamsNavigationLink
                path="/teams-and-services/schedules"
                className="inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium text-gray-300 hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
              >
                Back to schedules
              </TeamsNavigationLink>
              <p aria-live="polite" className="mr-auto self-center text-sm text-gray-300">
                {isDirty ? "Unsaved changes" : saveSuccess || (currentData ? "All changes saved" : "")}
              </p>
              {canSaveCurrentSettings && isDirty ? (
                <Button variant="primary" onClick={() => void save()} isLoading={saving} disabled={saving || Boolean(timingValidationError)}>
                  Save changes
                </Button>
              ) : null}
            </div>
          </div>
        )}
        </>
      );

  if (!teamId) return null;

  if (presentation === "summary") {
    const settingsPath = `/teams-and-services/scheduling?teamId=${encodeURIComponent(teamId)}&period=${encodeURIComponent(periodId)}`;
    const nextAction = summaryPlan?.actions.find((action) =>
      action.state === "manual" || (action.enabled && ["planned", "pending", "retryable_failure", "claimed", "review_required"].includes(action.state)));
    const actionDate = nextAction?.localDate
      ? `${formatPlainDate(nextAction.localDate)}${nextAction.localTime ? ` at ${nextAction.localTime}` : ""}`
      : "";
    const needsAttention = summaryPlan?.actions.some((action) => getTimelineActionStatus(action) === "Needs attention");
    return (
      <section aria-labelledby="scheduling-automation-summary-title" className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-y border-gray-700 py-2">
        <div className="min-w-0">
          <h2 id="scheduling-automation-summary-title" className="text-sm font-semibold text-gray-100">Scheduling automation</h2>
          <p className="text-xs text-gray-400">{periodName(periodId)} · {existingScheduleStatus}</p>
          {summaryLoading ? <p role="status" className="text-xs text-gray-400">Checking this cycle…</p> : null}
          {!summaryLoading && summaryError ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-amber-200">
              <span>Could not load this cycle. Retry to check upcoming actions.</span>
              <Button variant="tertiary" onClick={() => setSummaryRetryCount((count) => count + 1)}>Retry</Button>
            </div>
          ) : null}
          {!summaryLoading && summaryPlan && nextAction ? (
            <p className={`text-xs ${needsAttention ? "text-amber-200" : "text-gray-300"}`}>
              {needsAttention ? "An automation action needs attention." : nextAction.state === "manual"
                ? "Leader review and publication are next."
                : `Next: ${actionTitles[nextAction.actionType] || "automation action"}${actionDate ? ` · ${actionDate}` : ""} · ${getTimelineActionStatus(nextAction).toLowerCase()}.`}
            </p>
          ) : null}
          {!summaryLoading && summaryPlan && !nextAction ? <p className="text-xs text-gray-400">No upcoming automatic actions. A leader still reviews and publishes.</p> : null}
          {!summaryLoading && !summaryError && !summaryPlan ? <p className="text-xs text-gray-400">No saved automation cycle for this period.</p> : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <TeamsNavigationLink path={`${settingsPath}#scheduling-timeline`} className="text-sm font-medium text-cyan-300 underline underline-offset-2">
            Open timeline
          </TeamsNavigationLink>
          <TeamsNavigationLink path={`${settingsPath}#schedule-automation`} className="text-sm font-medium text-cyan-300 underline underline-offset-2">
            Settings
          </TeamsNavigationLink>
        </div>
      </section>
    );
  }

  return (
    <div className="flex w-full flex-col gap-5 text-gray-100">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-gray-700 pb-4">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-cyan-200">Teams and Services · {teamName || "Team"}</p>
          <h1 className="mt-1 text-xl font-semibold text-white sm:text-2xl">Scheduling automation</h1>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-gray-300">Set when WorshipSync prepares availability requests and draft schedules, choose notification channels, and review this cycle. All dates use {serviceTimeZone || "the church timezone"}; publication always needs a leader.</p>
        </div>
        <TeamsNavigationLink path="/teams-and-services/schedules" className="inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium text-cyan-200 underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400">
          Back to schedules
        </TeamsNavigationLink>
      </header>

      <nav aria-label="Scheduling settings sections" className="flex flex-wrap gap-2 border-b border-gray-700 pb-3">
        <a href="#schedule-automation" className="rounded-md px-3 py-2 text-sm font-medium text-gray-200 hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400">Scheduling automation</a>
        <a href="#notification-settings" className="rounded-md px-3 py-2 text-sm font-medium text-gray-200 hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400">Notifications</a>
        <a href="#scheduling-timeline" className="rounded-md px-3 py-2 text-sm font-medium text-gray-200 hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400">Scheduling timeline</a>
      </nav>

      {settingsContent}
    </div>
  );
};

export default SchedulingAutomationPanel;
