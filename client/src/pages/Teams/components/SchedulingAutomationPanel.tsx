import { canAuthorizeHistoricalEmail } from "../../../../../shared/schedulingAutomationPolicy";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Button from "../../../components/Button/Button";
import Select from "../../../components/Select/Select";
import ConfirmDialog from "../../../components/Modal/ConfirmDialog";
import SchedulingSettingsActionBar from "./SchedulingSettingsActionBar";
import NotificationPurposeSummary from "./NotificationPurposeSummary";
import ChurchSchedulingPreparationControls from "./ChurchSchedulingPreparationControls";
import TeamsNavigationLink from "./TeamsNavigationLink";
import ChurchMessagingStatusPanel from "./ChurchMessagingStatusPanel";
import { Link, useLocation } from "react-router-dom";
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
type MutationKind = "routine-save" | "activation" | "form-creation" | "email-delivery" |
  "draft-preparation" | "published-channel" | "sms-authorization" |
  "assignment-follow-ups" | "upcoming-reminders" | "catch-up" | "preparation";
type SettingsMutation = { id: number; ownerKey: string; kind: MutationKind; requiredPermission: "defaults" | "team" };
type PendingConfirmation = {
  ownerKey: string;
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => void;
};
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

const getTimelineActionStatus = (action: SchedulingCycleAction, isSavedCycle = false) => {
  if (action.requiresPreparationAuthorization || (action.requiresCatchUpAuthorization && canAuthorizeHistoricalEmail(action))) return "Needs attention";
  if (action.state === "manual") return isSavedCycle ? "Publication status not tracked" : "Leader review required";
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
    if (action.actionType === "prepare_schedule_draft") return "Preparation complete";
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

const describeChannelDelivery = (channel: NotificationChannel, data: SchedulingAutomationResponse) => {
  if (channel === "off") return "No delivery channel is selected.";
  const requirements: string[] = [];
  if (data.defaults.availabilityAutomationEnabled !== true) requirements.push("church scheduling automation is off");
  if (channelIncludes(channel, "email")) {
    if (data.defaults.availabilityEmailDeliveryEnabled !== true) requirements.push("automatic email is off");
    else requirements.push("email preferences and provider availability are checked when sending");
  }
  if (channelIncludes(channel, "sms")) {
    if (data.defaults.automaticSmsDeliveryEnabled !== true || !data.defaults.automaticSmsDeliveryAuthorizedBy) {
      requirements.push("church texting authorization is missing");
    }
    if (data.smsMessagingReady === false) requirements.push("text message setup is unavailable");
    else if (data.smsMessagingReady !== true) requirements.push("text message setup could not be confirmed");
    if (data.smsServerGateEnabled === false) requirements.push("automatic texting is unavailable");
    else if (data.smsServerGateEnabled !== true) requirements.push("automatic texting availability could not be confirmed");
    requirements.push("current volunteer consent and eligibility are checked before sending");
  }
  return requirements.join("; ") + ".";
};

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

const Timeline = ({ plan, serviceTimeZone, onAuthorizeCatchUp, onAuthorizePreparation, catchUpActionId = "", isSavedCycle = false, mutationsDisabled = false }: {
  plan: PlannedCycle;
  serviceTimeZone: string | null;
  onAuthorizeCatchUp?: (action: SchedulingCycleAction) => void;
  onAuthorizePreparation?: (action: SchedulingCycleAction) => void;
  catchUpActionId?: string;
  isSavedCycle?: boolean;
  mutationsDisabled?: boolean;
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
            <div className="text-sm text-gray-300">
              {isSavedCycle
                ? <p>Publication status is not included in this cycle record. Check the schedule workspace.</p>
                : <p>Leader decision; publication is never automatic.</p>}
              {isSavedCycle ? (
                <Link className="mt-1 inline-block font-medium text-cyan-300 underline"
                  to={`/teams-and-services/schedules?teamId=${encodeURIComponent(action.teamId)}&period=${encodeURIComponent(action.periodId)}`}>
                  Check schedule workspace
                </Link>
              ) : null}
            </div>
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
                  disabled={Boolean(catchUpActionId) || mutationsDisabled} onClick={() => onAuthorizeCatchUp(action)}>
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
                  disabled={Boolean(catchUpActionId) || mutationsDisabled} onClick={() => onAuthorizePreparation(action)}>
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
          {getTimelineActionStatus(action, isSavedCycle)}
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
  const [previewState, setPreviewState] = useState<"idle" | "calculating" | "ready" | "failed">("idle");
  const [previewRetryCount, setPreviewRetryCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [activeMutation, setActiveMutation] = useState<SettingsMutation | null>(null);
  const activeMutationRef = useRef<SettingsMutation | null>(null);
  const mutationSequenceRef = useRef(0);
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);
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
  const location = useLocation();
  const ownerKey = JSON.stringify([churchId, teamId, periodId]);
  const ownerKeyRef = useRef(ownerKey);
  ownerKeyRef.current = ownerKey;
  const permissionsRef = useRef({ canManageDefaults, canManageTeam });
  permissionsRef.current = { canManageDefaults, canManageTeam };
  const mutationPending = activeMutation !== null;
  const mutationForCurrentScope = activeMutation?.ownerKey === ownerKey ? activeMutation : null;
  const saving = mutationForCurrentScope?.kind === "routine-save";
  const activationSaving = mutationForCurrentScope?.kind === "activation" || mutationForCurrentScope?.kind === "form-creation";
  const emailDeliverySaving = mutationForCurrentScope?.kind === "email-delivery";
  const draftPreparationSaving = mutationForCurrentScope?.kind === "draft-preparation";
  const publishedNotificationsSaving = mutationForCurrentScope?.kind === "published-channel" || mutationForCurrentScope?.kind === "sms-authorization";
  const confirmationFollowUpsSaving = mutationForCurrentScope?.kind === "assignment-follow-ups";
  const upcomingServiceRemindersSaving = mutationForCurrentScope?.kind === "upcoming-reminders";
  const requestMutation = (kind: MutationKind, requiredPermission: "defaults" | "team" = scope === "church" ? "defaults" : "team"): SettingsMutation | null => {
    if (activeMutationRef.current) return null;
    if ((requiredPermission === "defaults" && !permissionsRef.current.canManageDefaults) ||
        (requiredPermission === "team" && !permissionsRef.current.canManageTeam)) {
      setSaveError("Your scheduling settings access changed. Reload the page before making another change.");
      return null;
    }
    const mutation = { id: ++mutationSequenceRef.current, ownerKey, kind, requiredPermission };
    activeMutationRef.current = mutation;
    setActiveMutation(mutation);
    onSavingChange?.(true);
    return mutation;
  };
  const requestConfirmation = (confirmation: Omit<PendingConfirmation, "ownerKey">) => {
    setPendingConfirmation({ ...confirmation, ownerKey });
  };
  const isCurrentMutation = (mutation: SettingsMutation) =>
    activeMutationRef.current?.id === mutation.id && ownerKeyRef.current === mutation.ownerKey &&
    (mutation.requiredPermission === "defaults"
      ? permissionsRef.current.canManageDefaults
      : permissionsRef.current.canManageTeam);
  const finishMutation = (mutation: SettingsMutation) => {
    if (activeMutationRef.current?.id !== mutation.id) return;
    activeMutationRef.current = null;
    setActiveMutation(null);
    onSavingChange?.(false);
  };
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
    setPendingConfirmation(null);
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
    setPreviewState("idle");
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
    if (!isOpen || (!teamId && !canManageDefaults) || dataOwnerKey === ownerKey) return undefined;
    void load();
    return () => { settingsRequestRef.current += 1; };
  }, [canManageDefaults, dataOwnerKey, isOpen, load, ownerKey, teamId]);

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

  useEffect(() => {
    const sectionId = location.hash.slice(1);
    if (!isOpen || !currentData || !["schedule-automation", "notification-settings", "scheduling-timeline"].includes(sectionId)) return undefined;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(sectionId)?.scrollIntoView({ block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [currentData, isOpen, location.hash, ownerKey]);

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
    if (!saveSuccess) return undefined;
    const timeout = window.setTimeout(() => setSaveSuccess(""), 4000);
    return () => window.clearTimeout(timeout);
  }, [saveSuccess]);

  useEffect(() => {
    if (!isOpen || !teamId || !currentData || !effectiveForDraft) {
      setPreview(null);
      setPreviewState("idle");
      return undefined;
    }
    const validationError = validateSchedulingTiming(effectiveForDraft);
    if (validationError) {
      setPreview(null);
      setPreviewError("");
      setPreviewState("idle");
      return undefined;
    }
    const requestId = ++previewRequestRef.current;
    setPreview(null);
    setPreviewState("idle");
    let active = true;
    const timeout = window.setTimeout(() => {
      setPreviewError("");
      setPreviewState("calculating");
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
        if (active && requestId === previewRequestRef.current) {
          setPreview({
            cycle: result.preview.cycle,
            actions: result.preview.actions,
            requestTiming: result.preview.requestTiming,
          });
          setPreviewState("ready");
        }
      }).catch((error: unknown) => {
        if (active && requestId === previewRequestRef.current) {
          setPreviewError(error instanceof Error ? error.message : "Could not calculate this timeline.");
          setPreviewState("failed");
        }
      });
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [canManageDefaults, churchId, currentData, defaultsDraft, effectiveForDraft, isOpen, overrideDraft, overrideMode, periodId, previewRetryCount, scope, teamId]);

  const savedView = useMemo(() => snapshot
    ? cycleFromSaved(snapshot, savedActions)
    : null, [savedActions, snapshot]);
  const timingValidationError = validateSchedulingTiming(effectiveForDraft);

  const runCatchUpAuthorization = async (action: SchedulingCycleAction) => {
    const mutation = requestMutation("catch-up", "defaults");
    if (!mutation) return;
    setCatchUpActionId(action.actionId);
    setSaveError("");
    try {
      await authorizeSchedulingEmailCatchUp(churchId, teamId, action.actionId);
      if (!isCurrentMutation(mutation)) return;
      const result = await getSchedulingCycle(churchId, teamId, periodId);
      if (!isCurrentMutation(mutation)) return;
      setSnapshot(result.savedCycle || null);
      setSavedActions(result.savedActions || []);
    } catch (error) {
      if (isCurrentMutation(mutation)) {
        setSaveError(error instanceof Error ? error.message : "Could not authorize this catch-up notification.");
      }
    } finally {
      if (activeMutationRef.current?.id === mutation.id) setCatchUpActionId("");
      finishMutation(mutation);
    }
  };

  const authorizeCatchUp = (action: SchedulingCycleAction) => {
    if (mutationPending || !canManageDefaults || action.requiresCatchUpAuthorization !== true || !canAuthorizeHistoricalEmail(action)) return;
    const label = actionTitles[action.actionType] || "availability notification";
    requestConfirmation({
      title: "Authorize one catch-up email?",
      description: `This can send one overdue ${label.toLowerCase()} for ${teamName || "this team"} in ${periodName(action.periodId)} if the form, recipients, and current settings still qualify. No other past notifications will be sent.`,
      confirmLabel: "Authorize catch-up",
      onConfirm: () => { void runCatchUpAuthorization(action); },
    });
  };

  const runPreparationAuthorization = async (action: SchedulingCycleAction) => {
    const mutation = requestMutation("preparation", "defaults");
    if (!mutation) return;
    setCatchUpActionId(action.actionId);
    setSaveError("");
    try {
      await authorizeSchedulingDraftPreparation(churchId, teamId, action.actionId);
      if (!isCurrentMutation(mutation)) return;
      const result = await getSchedulingCycle(churchId, teamId, periodId);
      if (!isCurrentMutation(mutation)) return;
      setSnapshot(result.savedCycle || null);
      setSavedActions(result.savedActions || []);
    } catch (error) {
      if (isCurrentMutation(mutation)) {
        setSaveError(error instanceof Error ? error.message : "Could not authorize this schedule preparation.");
      }
    } finally {
      if (activeMutationRef.current?.id === mutation.id) setCatchUpActionId("");
      finishMutation(mutation);
    }
  };

  const authorizePreparation = (action: SchedulingCycleAction) => {
    if (mutationPending || !canManageDefaults || action.actionType !== "prepare_schedule_draft" ||
        action.requiresPreparationAuthorization !== true) return;
    requestConfirmation({
      title: "Authorize this schedule preparation?",
      description: `Allow a one-time preparation attempt for ${teamName || "this team"}'s ${periodName(action.periodId)} schedule? Existing assignments stay in place. Leaders still review and publish the schedule, and this action does not send email.`,
      confirmLabel: "Authorize preparation",
      onConfirm: () => { void runPreparationAuthorization(action); },
    });
  };

  const save = async (smsConfirmed = false) => {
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
      : currentData.assignmentNotificationChannels?.assignmentConfirmationFollowUp ||
        currentData.defaults.assignmentConfirmationFollowUpNotificationChannel || "off";
    const currentReminderChannel = scope === "church"
      ? currentData.defaults.upcomingServiceReminderNotificationChannel ||
        (currentData.defaults.automaticUpcomingServiceRemindersEnabled ? "email" : "off")
      : currentData.assignmentNotificationChannels?.upcomingServiceReminder ||
        currentData.defaults.upcomingServiceReminderNotificationChannel || "off";
    const selectedConfirmationChannel = scope === "church" ? confirmationFollowUpChannelDefaultDraft
      : confirmationFollowUpTeamChannelSetting === "inherit" ? currentConfirmationChannel : confirmationFollowUpTeamChannelSetting;
    const selectedReminderChannel = scope === "church" ? upcomingServiceReminderChannelDefaultDraft
      : upcomingServiceReminderTeamChannelSetting === "inherit" ? currentReminderChannel : upcomingServiceReminderTeamChannelSetting;
    const selectedRequestChannel = scope === "church" ? requestChannelDefaultDraft
      : requestTeamChannelSetting === "inherit" ? churchRequestChannel : requestTeamChannelSetting;
    const selectedFollowUpChannel = scope === "church" ? followUpChannelDefaultDraft
      : followUpTeamChannelSetting === "inherit" ? churchFollowUpChannel : followUpTeamChannelSetting;
    const willSelectSms = [
      [selectedRequestChannel, currentRequestChannel],
      [selectedFollowUpChannel, currentFollowUpChannel],
      [selectedConfirmationChannel, currentConfirmationChannel],
      [selectedReminderChannel, currentReminderChannel],
    ].some(([selected, current]) => selectsSms(selected as PublishedChannelSetting) &&
      !selectsSms(current as PublishedChannelSetting));
    if (willSelectSms && !smsConfirmed) {
      requestConfirmation({
        title: "Select text message channels?",
        description: `Use text messages for eligible scheduling notifications${scope === "team"
          ? ` for ${teamName || "this team"}` : " covered by your church defaults"}? This does not authorize delivery or send a message. Church authorization, current consent, and messaging readiness are still required. Changing channels does not resend accepted messages.`,
        confirmLabel: "Select channels",
        onConfirm: () => { void save(true); },
      });
      return;
    }
    const mutation = requestMutation("routine-save");
    if (!mutation) return;
    const requestedOwner = mutation.ownerKey;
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
        if (isCurrentMutation(mutation)) {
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
        if (isCurrentMutation(mutation)) {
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
      if (isCurrentMutation(mutation)) {
        setSaveError(error instanceof Error ? error.message : "Could not save scheduling settings. Your changes are still here.");
      }
    } finally {
      finishMutation(mutation);
    }
  };

  const runDefaultMutation = async (
    kind: MutationKind,
    operation: () => Promise<{ defaults: SchedulingAutomationResponse["defaults"] }>,
    fallbackMessage: string,
  ) => {
    const mutation = requestMutation(kind, "defaults");
    if (!mutation) return;
    setSaveError("");
    setSaveSuccess("");
    try {
      const result = await operation();
      if (isCurrentMutation(mutation)) {
        setData((previous) => previous && dataOwnerKey === mutation.ownerKey
          ? { ...previous, defaults: result.defaults }
          : previous);
        setSaveSuccess("Changes saved.");
      }
    } catch (error) {
      if (isCurrentMutation(mutation)) {
        setSaveError(error instanceof Error ? error.message : fallbackMessage);
      }
    } finally {
      finishMutation(mutation);
    }
  };

  const runAvailabilityAutomation = (enabled: boolean) => {
    if (!currentData) return;
    const activationReviewContext = teamId && periodId ? { teamId, periodId } : {};
    void runDefaultMutation("activation", () => setAvailabilityAutomation(churchId, {
      enabled,
      formCreationEnabled: currentData.defaults.availabilityFormCreationEnabled === true,
      revision: currentData.defaults.revision,
      ...activationReviewContext,
      confirmAlreadyStarted: enabled,
    }), "Could not update church availability automation.");
  };

  const changeAutomationActivation = () => {
    if (!currentData || !canManageDefaults || mutationPending) return;
    const enabled = currentData.defaults.availabilityAutomationEnabled !== true;
    if (enabled && (!teamId || !periodId)) {
      setSaveError("Select a team and schedule period before enabling church-wide availability automation.");
      return;
    }
    if (enabled) {
      requestConfirmation({
        title: "Enable church-wide availability automation?",
        description: `This applies across your church. The ${teamName || "selected team"} timeline for ${periodName(periodId)} is a review aid; team overrides still apply. Form creation and message delivery have separate controls.`,
        confirmLabel: "Enable automation",
        onConfirm: () => runAvailabilityAutomation(true),
      });
    } else {
      runAvailabilityAutomation(false);
    }
  };

  const runFormCreationActivation = (formCreationEnabled: boolean) => {
    if (!currentData) return;
    const activationReviewContext = teamId && periodId ? { teamId, periodId } : {};
    void runDefaultMutation("form-creation", () => setAvailabilityAutomation(churchId, {
      enabled: currentData.defaults.availabilityAutomationEnabled === true,
      formCreationEnabled,
      revision: currentData.defaults.revision,
      ...activationReviewContext,
      confirmAlreadyStarted: formCreationEnabled,
    }), "Could not update automatic form creation.");
  };

  const changeFormCreationActivation = () => {
    if (!currentData || !canManageDefaults || mutationPending) return;
    const enabled = currentData.defaults.availabilityFormCreationEnabled !== true;
    if (enabled) {
      requestConfirmation({
        title: "Enable automatic form creation?",
        description: "This lets eligible scheduling cycles across your church create availability forms and private response links. It does not send email or text messages, and previously accepted notifications are not replayed.",
        confirmLabel: "Enable form creation",
        onConfirm: () => runFormCreationActivation(true),
      });
    } else {
      runFormCreationActivation(false);
    }
  };

  const runEmailDelivery = (enabled: boolean) => {
    if (!currentData) return;
    void runDefaultMutation("email-delivery", () => setAvailabilityEmailDelivery(churchId, {
      enabled,
      revision: currentData.defaults.revision,
      confirmed: enabled,
    }), "Could not update automatic availability email.");
  };

  const changeEmailDelivery = () => {
    if (!currentData || !canManageDefaults || mutationPending) return;
    const enabled = currentData.defaults.availabilityEmailDeliveryEnabled !== true;
    if (enabled) {
      requestConfirmation({
        title: "Enable automatic availability email?",
        description: "This applies across your church for eligible recipients. Emails include personalized response links; current preferences and delivery checks still apply. Previously accepted messages are not sent again.",
        confirmLabel: "Enable email delivery",
        onConfirm: () => runEmailDelivery(true),
      });
    } else {
      runEmailDelivery(false);
    }
  };

  const runDraftPreparation = (enabled: boolean) => {
    if (!currentData) return;
    void runDefaultMutation("draft-preparation", () => setAutomaticDraftPreparation(churchId, {
      enabled,
      revision: currentData.defaults.revision,
    }), "Could not update automatic draft preparation.");
  };

  const changeDraftPreparation = () => {
    if (!currentData || !canManageDefaults || mutationPending) return;
    const enabled = currentData.defaults.automaticDraftPreparationEnabled !== true;
    if (enabled) {
      requestConfirmation({
        title: "Enable church-wide draft preparation?",
        description: "Eligible teams can receive an automatically prepared private draft. Existing assignments stay in place, team overrides continue to apply, and leaders still review and publish every schedule.",
        confirmLabel: "Enable draft preparation",
        onConfirm: () => runDraftPreparation(true),
      });
    } else {
      runDraftPreparation(false);
    }
  };

  const runAssignmentConfirmationFollowUps = (enabled: boolean) => {
    if (!currentData) return;
    void runDefaultMutation("assignment-follow-ups", () => setAssignmentConfirmationFollowUps(churchId, {
      enabled,
      revision: currentData.defaults.revision,
      confirmed: enabled,
    }), "Could not update assignment confirmation follow-ups.");
  };

  const changeAssignmentConfirmationFollowUps = () => {
    if (!currentData || !canManageDefaults || mutationPending) return;
    const enabled = currentData.defaults.automaticAssignmentConfirmationFollowUpsEnabled !== true;
    if (enabled) {
      requestConfirmation({
        title: "Enable church-wide assignment follow-ups?",
        description: `Send one follow-up for eligible unanswered assignments across your church, ${Number(currentData.defaults.settings?.assignmentConfirmationFollowUpAfterDays || 3)} calendar days after an initial message is accepted? Team overrides can change or disable this purpose. Already due deliveries are not caught up.`,
        confirmLabel: "Enable follow-ups",
        onConfirm: () => runAssignmentConfirmationFollowUps(true),
      });
    } else {
      runAssignmentConfirmationFollowUps(false);
    }
  };

  const runUpcomingServiceReminders = (enabled: boolean) => {
    if (!currentData) return;
    void runDefaultMutation("upcoming-reminders", () => setUpcomingServiceReminders(churchId, {
      enabled,
      revision: currentData.defaults.revision,
      confirmed: enabled,
    }), "Could not update upcoming service reminders.");
  };

  const changeUpcomingServiceReminders = () => {
    if (!currentData || !canManageDefaults || mutationPending) return;
    const enabled = currentData.defaults.automaticUpcomingServiceRemindersEnabled !== true;
    if (enabled) {
      requestConfirmation({
        title: "Enable church-wide service reminders?",
        description: `Send one reminder ${Number(currentData.defaults.settings?.upcomingServiceReminderAfterDays || 7)} church-local calendar days before each eligible service across your church? Team overrides can change or disable this purpose. Late schedules are not caught up; current assignment, consent, and delivery checks still apply.`,
        confirmLabel: "Enable reminders",
        onConfirm: () => runUpcomingServiceReminders(true),
      });
    } else {
      runUpcomingServiceReminders(false);
    }
  };

  const runPublishedScheduleChannel = (channel: "off" | "email" | "sms" | "both") => {
    if (!currentData) return;
    void runDefaultMutation("published-channel", () => setAutomaticPublishedScheduleNotifications(churchId, {
      channel,
      revision: currentData.defaults.revision,
      confirmed: channel !== "off",
    }), "Could not update published schedule channels.");
  };

  const changePublishedScheduleChannel = (channel: "off" | "email" | "sms" | "both") => {
    if (!currentData || !canManageDefaults || mutationPending) return;
    if (channel === "off") {
      runPublishedScheduleChannel(channel);
      return;
    }
    const channelName = channel === "both" ? "email and text messages" : channel === "sms" ? "text messages" : "email";
    requestConfirmation({
      title: "Change church-wide publication notifications?",
      description: `Use ${channelName} for eligible volunteers after a leader publishes a schedule for any team in your church? This applies to new publications only. Selecting text messages does not authorize delivery; consent and messaging readiness are checked separately.`,
      confirmLabel: "Save channel",
      onConfirm: () => runPublishedScheduleChannel(channel),
    });
  };

  const runAutomaticSmsAuthorization = (enabled: boolean) => {
    if (!currentData) return;
    void runDefaultMutation("sms-authorization", () => setAutomaticSmsDeliveryAuthorization(churchId, {
      enabled,
      revision: currentData.defaults.revision,
      confirmed: enabled,
    }), "Could not update automatic texting authorization.");
  };

  const changeAutomaticSmsAuthorization = () => {
    if (!currentData || !canManageDefaults || mutationPending) return;
    const enabled = currentData.defaults.automaticSmsDeliveryEnabled !== true;
    requestConfirmation({
      title: enabled ? "Authorize automatic texting?" : "Revoke automatic texting authorization?",
      description: enabled
        ? "Authorize text delivery across your church for purposes with a saved text channel? This does not select channels or send messages. Consent, provider readiness, and delivery checks still apply."
        : "Revoke church-wide automatic texting authorization? Saved channel choices remain, but automatic text delivery will stop when authorization is checked again.",
      confirmLabel: enabled ? "Authorize texting" : "Revoke authorization",
      destructive: !enabled,
      onConfirm: () => runAutomaticSmsAuthorization(enabled),
    });
  };

  const restoreSavedDrafts = () => {
    if (!currentData) return;
    const savedDefaults = currentData.defaults;
    const savedOverride = currentData.override;
    if (savedDefaults.settings) setDefaultsDraft(cloneSettings(savedDefaults.settings));
    setOverrideMode(savedOverride?.mode || "inherit");
    setDraftPreparationMode(savedOverride?.automaticDraftPreparationMode || "inherit");
    setPublishedChannelSetting(savedOverride?.publishedScheduleNotificationChannelMode === "override"
      ? savedOverride.publishedScheduleNotificationChannel || "off"
      : savedOverride?.automaticPublishedScheduleNotificationsMode === "disabled" ? "off" : "inherit");
    setRequestChannelDefaultDraft((savedDefaults.availabilityRequestNotificationChannel ||
      (savedDefaults.availabilityEmailDeliveryEnabled ? "email" : "off")) as NotificationChannel);
    setFollowUpChannelDefaultDraft((savedDefaults.availabilityFollowUpNotificationChannel ||
      (savedDefaults.availabilityEmailDeliveryEnabled ? "email" : "off")) as NotificationChannel);
    setRequestTeamChannelSetting(savedOverride?.availabilityRequestNotificationChannelMode === "override"
      ? savedOverride.availabilityRequestNotificationChannel || "off" : "inherit");
    setFollowUpTeamChannelSetting(savedOverride?.availabilityFollowUpNotificationChannelMode === "override"
      ? savedOverride.availabilityFollowUpNotificationChannel || "off" : "inherit");
    setConfirmationFollowUpsMode(savedOverride?.automaticAssignmentConfirmationFollowUpsMode || "inherit");
    setConfirmationFollowUpChannelDefaultDraft((savedDefaults.assignmentConfirmationFollowUpNotificationChannel ||
      (savedDefaults.automaticAssignmentConfirmationFollowUpsEnabled ? "email" : "off")) as NotificationChannel);
    setConfirmationFollowUpTeamChannelSetting(savedOverride?.assignmentConfirmationFollowUpNotificationChannelMode === "override"
      ? savedOverride.assignmentConfirmationFollowUpNotificationChannel || "off" : "inherit");
    setConfirmationFollowUpAfterDays(Number(savedOverride?.automaticAssignmentConfirmationFollowUpAfterDays ||
      savedDefaults.settings?.assignmentConfirmationFollowUpAfterDays || 3));
    setUpcomingServiceRemindersMode(savedOverride?.automaticUpcomingServiceRemindersMode || "inherit");
    setUpcomingServiceReminderChannelDefaultDraft((savedDefaults.upcomingServiceReminderNotificationChannel ||
      (savedDefaults.automaticUpcomingServiceRemindersEnabled ? "email" : "off")) as NotificationChannel);
    setUpcomingServiceReminderTeamChannelSetting(savedOverride?.upcomingServiceReminderNotificationChannelMode === "override"
      ? savedOverride.upcomingServiceReminderNotificationChannel || "off" : "inherit");
    setUpcomingServiceReminderAfterDays(Number(savedOverride?.automaticUpcomingServiceReminderAfterDays ||
      savedDefaults.settings?.upcomingServiceReminderAfterDays || 7));
    setOverrideDraft(cloneSettings(savedOverride?.settings || savedDefaults.settings!));
    setPreviewError("");
    setSaveError("");
    setSaveSuccess("");
  };

  const discardChanges = () => {
    if (mutationPending || !isDirty || !currentData) return;
    requestConfirmation({
      title: "Discard unsaved changes?",
      description: "This restores the last saved church defaults or team settings. Confirmed activation and authorization changes are saved separately and will not be reversed.",
      confirmLabel: "Discard changes",
      destructive: true,
      onConfirm: restoreSavedDrafts,
    });
  };

  const confirmReloadSavedSettings = () => {
    if (mutationPending || !isDirty) return;
    requestConfirmation({
      title: "Reload saved settings?",
      description: "Reloading replaces your unsaved edits with the latest saved settings from the server.",
      confirmLabel: "Reload settings",
      destructive: true,
      onConfirm: () => { void load(); },
    });
  };

  const isInherit = overrideMode === "inherit";
  const isTeamSettingsEditable = scope === "team" && overrideMode === "customize" && canManageTeam;
  const canEditCurrentSettings = scope === "church" ? canManageDefaults : isTeamSettingsEditable;
  const canSaveCurrentSettings = scope === "church" ? canManageDefaults : canManageTeam;
  const selectedTeamOverride = currentData?.override;
  const savedEffectiveSettings = currentData
    ? scope === "team" && currentData.override?.mode === "customize"
      ? currentData.override.settings || currentData.defaults.settings
      : currentData.defaults.settings
    : null;
  const churchPublishedChannel = currentData?.defaults.publishedScheduleNotificationChannel ||
    (currentData?.defaults.automaticPublishedScheduleNotificationsEnabled ? "email" : "off");
  const effectivePublishedChannel = publishedChannelSetting === "inherit"
    ? churchPublishedChannel : publishedChannelSetting;
  const churchRequestChannel = currentData?.defaults.availabilityRequestNotificationChannel ||
    (currentData?.defaults.availabilityEmailDeliveryEnabled ? "email" : "off");
  const churchFollowUpChannel = currentData?.defaults.availabilityFollowUpNotificationChannel ||
    (currentData?.defaults.availabilityEmailDeliveryEnabled ? "email" : "off");
  const effectiveRequestChannel = scope === "church"
    ? requestChannelDefaultDraft
    : requestTeamChannelSetting === "inherit" ? churchRequestChannel : requestTeamChannelSetting;
  const effectiveFollowUpChannel = scope === "church"
    ? followUpChannelDefaultDraft
    : followUpTeamChannelSetting === "inherit" ? churchFollowUpChannel : followUpTeamChannelSetting;
  const churchConfirmationFollowUpChannel = currentData?.defaults.assignmentConfirmationFollowUpNotificationChannel ||
    (currentData?.defaults.automaticAssignmentConfirmationFollowUpsEnabled ? "email" : "off");
  const effectiveConfirmationFollowUpChannel = scope === "church"
    ? confirmationFollowUpChannelDefaultDraft
    : confirmationFollowUpTeamChannelSetting === "inherit"
      ? churchConfirmationFollowUpChannel
      : confirmationFollowUpTeamChannelSetting;
  const churchUpcomingReminderChannel = currentData?.defaults.upcomingServiceReminderNotificationChannel ||
    (currentData?.defaults.automaticUpcomingServiceRemindersEnabled ? "email" : "off");
  const effectiveUpcomingReminderChannel = scope === "church"
    ? upcomingServiceReminderChannelDefaultDraft
    : upcomingServiceReminderTeamChannelSetting === "inherit"
      ? churchUpcomingReminderChannel
      : upcomingServiceReminderTeamChannelSetting;
  const savedRequestTeamChannel: PublishedChannelSetting = currentData?.override?.availabilityRequestNotificationChannelMode === "override"
    ? currentData.override.availabilityRequestNotificationChannel || "off" : "inherit";
  const savedFollowUpTeamChannel: PublishedChannelSetting = currentData?.override?.availabilityFollowUpNotificationChannelMode === "override"
    ? currentData.override.availabilityFollowUpNotificationChannel || "off" : "inherit";
  const savedConfirmationTeamChannel: PublishedChannelSetting = currentData?.override?.assignmentConfirmationFollowUpNotificationChannelMode === "override"
    ? currentData.override.assignmentConfirmationFollowUpNotificationChannel || "off" : "inherit";
  const savedReminderTeamChannel: PublishedChannelSetting = currentData?.override?.upcomingServiceReminderNotificationChannelMode === "override"
    ? currentData.override.upcomingServiceReminderNotificationChannel || "off" : "inherit";
  const requestChannelUnsaved = scope === "church"
    ? requestChannelDefaultDraft !== churchRequestChannel
    : requestTeamChannelSetting !== savedRequestTeamChannel;
  const followUpChannelUnsaved = scope === "church"
    ? followUpChannelDefaultDraft !== churchFollowUpChannel
    : followUpTeamChannelSetting !== savedFollowUpTeamChannel;
  const confirmationChannelUnsaved = scope === "church"
    ? confirmationFollowUpChannelDefaultDraft !== churchConfirmationFollowUpChannel
    : confirmationFollowUpTeamChannelSetting !== savedConfirmationTeamChannel;
  const reminderChannelUnsaved = scope === "church"
    ? upcomingServiceReminderChannelDefaultDraft !== churchUpcomingReminderChannel
    : upcomingServiceReminderTeamChannelSetting !== savedReminderTeamChannel;
  const selectedConfirmationAfterDays = scope === "team" && confirmationFollowUpsMode === "customize"
    ? confirmationFollowUpAfterDays
    : Number((scope === "church" ? defaultsDraft : currentData?.defaults.settings)?.assignmentConfirmationFollowUpAfterDays || 3);
  const selectedReminderAfterDays = scope === "team" && upcomingServiceRemindersMode === "customize"
    ? upcomingServiceReminderAfterDays
    : Number((scope === "church" ? defaultsDraft : currentData?.defaults.settings)?.upcomingServiceReminderAfterDays || 7);
  const requestChannelSource = scope === "church" ? "church default"
    : requestTeamChannelSetting === "inherit" ? "inherited church default" : "team override";
  const followUpChannelSource = scope === "church" ? "church default"
    : followUpTeamChannelSetting === "inherit" ? "inherited church default" : "team override";
  const confirmationChannelSource = scope === "church" ? "church default"
    : confirmationFollowUpTeamChannelSetting === "inherit" ? "inherited church default" : "team override";
  const reminderChannelSource = scope === "church" ? "church default"
    : upcomingServiceReminderTeamChannelSetting === "inherit" ? "inherited church default" : "team override";
  const savedPublishedChannelSetting: PublishedChannelSetting = currentData?.override?.publishedScheduleNotificationChannelMode === "override"
    ? currentData.override.publishedScheduleNotificationChannel || "off"
    : currentData?.override?.automaticPublishedScheduleNotificationsMode === "disabled" ? "off" : "inherit";
  const publishedChannelUnsaved = scope === "team" && publishedChannelSetting !== savedPublishedChannelSetting;
  const cycleAutomationStatus = !currentData?.defaults.availabilityAutomationEnabled
    ? "Paused because church-wide automation is off"
    : scope === "team" && overrideMode === "disabled"
      ? "Cycle planning is disabled for this team"
      : !currentData?.defaults.availabilityFormCreationEnabled
        ? "Eligible cycles can run, but automatic form creation is off"
        : "Available for eligible cycles";
  const effectiveDraftPreparationEnabled = Boolean(currentData?.defaults.automaticDraftPreparationEnabled) &&
    !(scope === "team" && draftPreparationMode === "disabled");
  const confirmationPurposeStatus = scope === "team" && confirmationFollowUpsMode === "disabled"
    ? "Disabled for this team"
    : !currentData?.defaults.automaticAssignmentConfirmationFollowUpsEnabled
      ? "Disabled church-wide"
      : !currentData?.defaults.availabilityAutomationEnabled
        ? "Paused because church-wide automation is off" : "Enabled for eligible assignments";
  const reminderPurposeStatus = scope === "team" && upcomingServiceRemindersMode === "disabled"
    ? "Disabled for this team"
    : !currentData?.defaults.automaticUpcomingServiceRemindersEnabled
      ? "Disabled church-wide"
      : !currentData?.defaults.availabilityAutomationEnabled
        ? "Paused because church-wide automation is off" : "Enabled for eligible services";
  const selectionValue = scope;
  const settingsControlsDisabled = loading || mutationPending || Boolean(pendingConfirmation);
  const hasActivationReviewContext = Boolean(teamId && /^\d{4}-(0[1-9]|1[0-2])$/.test(periodId));
  const changeScope = (nextScope: SettingsScope) => {
    if (nextScope === scope || (nextScope === "team" && !teamId) || mutationPending) return;
    if (isDirty) {
      const requestedOwner = ownerKey;
      requestConfirmation({
        title: "Discard changes and switch settings?",
        description: "Your unsaved changes will be discarded before showing the other settings scope. Confirmed activation and authorization changes remain saved.",
        confirmLabel: "Discard and switch",
        destructive: true,
        onConfirm: () => {
          if (ownerKeyRef.current !== requestedOwner) return;
          restoreSavedDrafts();
          setScope(nextScope);
        },
      });
      return;
    }
    setScope(nextScope);
  };
  const settingsContent = (
        <>
        {loading || !currentData ? <div>
          {loading ? <p role="status" className="text-sm text-gray-300">Loading scheduling settings…</p> : null}
          {saveError ? <p role="alert" className="mt-2 text-sm text-red-300">{saveError}</p> : null}
          {!loading && saveError ? <Button variant="tertiary" className="mt-2" onClick={() => void load()}>Retry settings</Button> : null}
        </div> : (
          <div className="space-y-4">
            <section id="schedule-automation" aria-labelledby="schedule-automation-heading" className="scroll-mt-20 space-y-3">
              <div>
                <h2 id="schedule-automation-heading" className="text-base font-semibold text-gray-100">Scheduling automation</h2>
                <p className="mt-1 text-sm text-gray-300">Choose when availability is collected and draft schedules are prepared. Automatic preparation never publishes a schedule.</p>
                {scope === "church" && canManageDefaults ? (
                <p className="mt-1 text-xs text-gray-400">{teamId
                  ? "Church defaults apply across your church. The selected team and period provide context for the timeline only."
                  : "Church defaults apply across your church. Cycle timing previews need a team, but these settings are still available without one."}</p>
                ) : scope === "team" ? (
                  <p className="mt-1 text-sm text-gray-300">
                    {overrideMode === "inherit" ? `${teamName || "This team"} uses church defaults for cycle planning.`
                      : overrideMode === "disabled" ? `Cycle planning is disabled for ${teamName || "this team"}.`
                        : `Cycle timing is customized for ${teamName || "this team"}.`}
                  </p>
                ) : null}
              </div>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              {canManageDefaults ? (
                <div className="w-full sm:max-w-sm">
                  <Select
                    label="Settings scope"
                    value={selectionValue}
                    onChange={(value) => changeScope(value === "church" ? "church" : "team")}
                    disabled={settingsControlsDisabled}
                    options={[
                      { label: "Church defaults", value: "church" },
                      ...(teamId ? [{ label: "Team settings", value: "team" }] : []),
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
                    disabled={settingsControlsDisabled}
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
                    disabled={settingsControlsDisabled}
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
                    {!hasActivationReviewContext ? (
                      <p role="status" className="mt-1 text-xs text-amber-200">
                        Enabling requires a team and schedule period for the activation review. Existing church-wide automation can still be disabled.
                      </p>
                    ) : null}
                  </div>
                  <Button
                    variant={currentData.defaults.availabilityAutomationEnabled ? "tertiary" : "primary"}
                    onClick={() => void changeAutomationActivation()}
                    isLoading={activationSaving}
                    disabled={settingsControlsDisabled ||
                      (!currentData.defaults.availabilityAutomationEnabled && !hasActivationReviewContext)}
                  >
                    {currentData.defaults.availabilityAutomationEnabled ? "Disable automation" : "Enable automation"}
                  </Button>
                </div>
              </div>
            ) : null}

            {scope === "church" && canManageDefaults ? (
              <ChurchSchedulingPreparationControls
                defaults={currentData.defaults}
                disabled={settingsControlsDisabled}
                formCreationSaving={activationSaving}
                draftPreparationSaving={draftPreparationSaving}
                onFormCreationChange={() => void changeFormCreationActivation()}
                onDraftPreparationChange={() => void changeDraftPreparation()}
              />
            ) : null}

            {effectiveForDraft ? (
              <SettingsFields
                settings={scope === "church" ? defaultsDraft || effectiveForDraft : overrideMode === "customize"
                  ? overrideDraft || effectiveForDraft
                  : defaultsDraft || effectiveForDraft}
                disabled={!canEditCurrentSettings || settingsControlsDisabled}
                onChange={(settings) => scope === "church"
                  ? setDefaultsDraft(settings)
                  : setOverrideDraft(settings)}
                validationError={timingValidationError}
              />
            ) : null}
            <p className="text-xs text-gray-400">Church timezone: {serviceTimeZone || "unavailable"}. Scheduling dates use this timezone.</p>
            <div className="rounded-lg border border-amber-700/60 bg-amber-950/20 px-3 py-2 text-sm text-amber-100">
              Volunteer responses remain open through the response-deadline date in the church timezone. Review and publication remain manual.
            </div>
            </section>

            <section id="notification-settings" aria-labelledby="notification-settings-heading" className="scroll-mt-20 space-y-3 border-t border-gray-700 pt-4">
              <div>
                <h2 id="notification-settings-heading" className="text-base font-semibold text-gray-100">Notifications</h2>
                <p className="mt-1 text-sm text-gray-300">Choose which updates volunteers and leaders receive. Recipient eligibility is checked when delivery work runs.</p>
                <p className="mt-1 text-xs text-gray-400">Channel and timing edits save together with Save changes. Turning a notification purpose on or off, and automatic texting authorization, are separate confirmed actions.</p>
              </div>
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
                  disabled={settingsControlsDisabled}
                  options={[
                    { label: `Use church default (${channelLabel(churchPublishedChannel)})`, value: "inherit" },
                    { label: "Off", value: "off" },
                    { label: "Email", value: "email" },
                    { label: "Text message", value: "sms" },
                    { label: "Email and text messages", value: "both" },
                  ]}
                />
                <p className="mt-1 text-sm text-gray-300">This team sends {effectivePublishedChannel === "off" ? "no automatic published schedule messages" : channelLabel(effectivePublishedChannel).toLowerCase()}.</p>
                <NotificationPurposeSummary purpose="Published schedule notifications"
                  purposeStatus={effectivePublishedChannel === "off" ? "Disabled for this team" : "Applied after a leader publishes a schedule"}
                  channel={effectivePublishedChannel as NotificationChannel}
                  channelSource={publishedChannelSetting === "inherit" ? "inherited church default" : "team override"}
                  channelUnsaved={publishedChannelUnsaved}
                  timing="After publication; no date is implied"
                  deliveryChecks={describeChannelDelivery(effectivePublishedChannel as NotificationChannel, currentData)} />
              </div>
            ) : null}

            {scope === "team" && canManageTeam ? (
              <div className="w-full sm:max-w-sm">
                <Select
                  label="Assignment confirmation follow-ups"
                  value={confirmationFollowUpsMode}
                  onChange={(value) => setConfirmationFollowUpsMode(value as ConfirmationFollowUpsMode)}
                  disabled={settingsControlsDisabled}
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
                  disabled={settingsControlsDisabled}
                  options={[
                    { label: `Use church default (${channelLabel(churchConfirmationFollowUpChannel)})`, value: "inherit" },
                    { label: "Off", value: "off" },
                    { label: "Email", value: "email" },
                    { label: "Text message", value: "sms" },
                    { label: "Email and text messages", value: "both" },
                  ]}
                />
                <NotificationPurposeSummary purpose="Assignment confirmation follow-ups"
                  purposeStatus={confirmationPurposeStatus}
                  channel={effectiveConfirmationFollowUpChannel as NotificationChannel}
                  channelSource={confirmationChannelSource}
                  channelUnsaved={confirmationChannelUnsaved}
                  timing={`${selectedConfirmationAfterDays} days after an eligible initial assignment message is accepted`}
                  timingUnsaved={scope === "team" && confirmationFollowUpsMode === "customize" &&
                    selectedConfirmationAfterDays !== Number(currentData.override?.automaticAssignmentConfirmationFollowUpAfterDays || currentData.defaults.settings?.assignmentConfirmationFollowUpAfterDays || 3)}
                  deliveryChecks={describeChannelDelivery(effectiveConfirmationFollowUpChannel as NotificationChannel, currentData)} />
                {confirmationFollowUpsMode === "inherit" ? <p className="text-xs text-gray-400">Using the church timing: {Number(currentData.defaults.settings?.assignmentConfirmationFollowUpAfterDays || 3)} days after the initial assignment message.</p> : null}
                {confirmationFollowUpsMode === "customize" ? (
                  <label className="mt-2 flex items-center gap-2 text-sm text-gray-300">
                    <span>Follow up after</span>
                    <input aria-label="Team assignment confirmation follow-up days" type="number" min={1} max={14}
                      value={confirmationFollowUpAfterDays} disabled={settingsControlsDisabled}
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
                  disabled={settingsControlsDisabled}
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
                  disabled={settingsControlsDisabled}
                  options={[
                    { label: `Use church default (${channelLabel(churchUpcomingReminderChannel)})`, value: "inherit" },
                    { label: "Off", value: "off" },
                    { label: "Email", value: "email" },
                    { label: "Text message", value: "sms" },
                    { label: "Email and text messages", value: "both" },
                  ]}
                />
                <NotificationPurposeSummary purpose="Upcoming service reminders"
                  purposeStatus={reminderPurposeStatus}
                  channel={effectiveUpcomingReminderChannel as NotificationChannel}
                  channelSource={reminderChannelSource}
                  channelUnsaved={reminderChannelUnsaved}
                  timing={`${selectedReminderAfterDays} days before each eligible service`}
                  timingUnsaved={scope === "team" && upcomingServiceRemindersMode === "customize" &&
                    selectedReminderAfterDays !== Number(currentData.override?.automaticUpcomingServiceReminderAfterDays || currentData.defaults.settings?.upcomingServiceReminderAfterDays || 7)}
                  deliveryChecks={describeChannelDelivery(effectiveUpcomingReminderChannel as NotificationChannel, currentData)} />
                {upcomingServiceRemindersMode === "inherit" ? <p className="text-xs text-gray-400">Using the church timing: {Number(currentData.defaults.settings?.upcomingServiceReminderAfterDays || 7)} days before each service.</p> : null}
                {upcomingServiceRemindersMode === "customize" ? (
                  <label className="mt-2 flex items-center gap-2 text-sm text-gray-300">
                    <span>Remind volunteers</span>
                    <input aria-label="Team upcoming service reminder days" type="number" min={1} max={14}
                      value={upcomingServiceReminderAfterDays} disabled={settingsControlsDisabled}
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
                      disabled={settingsControlsDisabled}
                      options={[
                        { label: "Off", value: "off" },
                        { label: "Email", value: "email" },
                        { label: "Text message", value: "sms" },
                        { label: "Email and text messages", value: "both" },
                      ]}
                    />
                    <p className="mt-1 text-xs text-gray-400">Remind volunteers about upcoming services they are scheduled to serve at. Text messages need church authorization, current volunteer consent, and available messaging setup.</p>
                    <NotificationPurposeSummary purpose="Upcoming service reminders"
                      purposeStatus={reminderPurposeStatus}
                      channel={upcomingServiceReminderChannelDefaultDraft}
                      channelSource="church default"
                      channelUnsaved={reminderChannelUnsaved}
                      timing={`${selectedReminderAfterDays} days before each eligible service`}
                      timingUnsaved={selectedReminderAfterDays !== Number(currentData.defaults.settings?.upcomingServiceReminderAfterDays || 7)}
                      deliveryChecks={describeChannelDelivery(upcomingServiceReminderChannelDefaultDraft, currentData)} />
                    <label className={`mt-2 flex items-center gap-2 text-sm ${currentData.defaults.automaticUpcomingServiceRemindersEnabled ? "text-gray-300" : "text-gray-400"}`}>
                      <span>Send</span>
                      <input aria-label="Upcoming service reminder lead days" type="number" min={1} max={14}
                        value={defaultsDraft?.upcomingServiceReminderAfterDays ?? 7}
                        disabled={!defaultsDraft || settingsControlsDisabled}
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
                    disabled={settingsControlsDisabled || (!currentData.defaults.automaticUpcomingServiceRemindersEnabled &&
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
                      disabled={settingsControlsDisabled}
                      options={[
                        { label: "Off", value: "off" },
                        { label: "Email", value: "email" },
                        { label: "Text message", value: "sms" },
                        { label: "Email and text messages", value: "both" },
                      ]}
                    />
                    <p className="mt-1 text-xs text-gray-400">Remind volunteers who have not accepted or declined an assignment. Text messages need church authorization and current volunteer consent; channel changes never resend accepted communication.</p>
                    <NotificationPurposeSummary purpose="Assignment confirmation follow-ups"
                      purposeStatus={confirmationPurposeStatus}
                      channel={confirmationFollowUpChannelDefaultDraft}
                      channelSource="church default"
                      channelUnsaved={confirmationChannelUnsaved}
                      timing={`${selectedConfirmationAfterDays} days after an eligible initial assignment message is accepted`}
                      timingUnsaved={selectedConfirmationAfterDays !== Number(currentData.defaults.settings?.assignmentConfirmationFollowUpAfterDays || 3)}
                      deliveryChecks={describeChannelDelivery(confirmationFollowUpChannelDefaultDraft, currentData)} />
                    <label className={`mt-2 flex items-center gap-2 text-sm ${currentData.defaults.automaticAssignmentConfirmationFollowUpsEnabled ? "text-gray-300" : "text-gray-400"}`}>
                      <span>Send</span>
                      <input aria-label="Assignment confirmation follow-up days" type="number" min={1} max={14}
                        value={defaultsDraft?.assignmentConfirmationFollowUpAfterDays ?? 3}
                        disabled={!defaultsDraft || settingsControlsDisabled}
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
                    disabled={settingsControlsDisabled || (!currentData.defaults.automaticAssignmentConfirmationFollowUpsEnabled &&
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
                      disabled={settingsControlsDisabled}
                      options={[
                        { label: "Off", value: "off" },
                        { label: "Email", value: "email" },
                        { label: "Text message", value: "sms" },
                        { label: "Email and text messages", value: "both" },
                      ]}
                    />
                <p className="mt-2 text-xs text-gray-400">Notify volunteers after a leader publishes a schedule. This applies to new publications only. Text messages need separate church authorization, current volunteer consent, and available messaging setup.</p>
                <NotificationPurposeSummary purpose="Published schedule notifications"
                  purposeStatus={churchPublishedChannel === "off" ? "Disabled because the channel is off" : "Enabled for new publications"}
                  channel={churchPublishedChannel as NotificationChannel}
                  channelSource="church default"
                  timing="After a leader publishes; no date is implied"
                  deliveryChecks={describeChannelDelivery(churchPublishedChannel as NotificationChannel, currentData)} />
                  </div>
                  <Button
                    id="automatic-sms-authorization"
                    variant={currentData.defaults.automaticSmsDeliveryEnabled ? "tertiary" : "primary"}
                    onClick={() => void changeAutomaticSmsAuthorization()}
                    isLoading={publishedNotificationsSaving}
                    disabled={settingsControlsDisabled}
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
                    disabled={settingsControlsDisabled ||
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
                    disabled={settingsControlsDisabled}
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
                    disabled={settingsControlsDisabled}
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
                <NotificationPurposeSummary purpose="Initial availability requests"
                  purposeStatus={cycleAutomationStatus}
                  channel={effectiveRequestChannel as NotificationChannel}
                  channelSource={requestChannelSource}
                  channelUnsaved={requestChannelUnsaved}
                  timing={`${effectiveForDraft?.availabilityRequestLeadDays ?? 14} days before schedule preparation`}
                  timingUnsaved={effectiveForDraft?.availabilityRequestLeadDays !== savedEffectiveSettings?.availabilityRequestLeadDays}
                  deliveryChecks={describeChannelDelivery(effectiveRequestChannel as NotificationChannel, currentData)} />
                <NotificationPurposeSummary purpose="Availability follow-ups for nonresponders"
                  purposeStatus={cycleAutomationStatus}
                  channel={effectiveFollowUpChannel as NotificationChannel}
                  channelSource={followUpChannelSource}
                  channelUnsaved={followUpChannelUnsaved}
                  timing={`${effectiveForDraft?.followUpAfterDays ?? 3} days after the initial availability request`}
                  timingUnsaved={effectiveForDraft?.followUpAfterDays !== savedEffectiveSettings?.followUpAfterDays}
                  deliveryChecks={describeChannelDelivery(effectiveFollowUpChannel as NotificationChannel, currentData)} />
                <NotificationPurposeSummary purpose="Leader response summary"
                  purposeStatus={!currentData.defaults.availabilityAutomationEnabled
                    ? "Paused because church-wide automation is off"
                    : currentData.defaults.availabilityEmailDeliveryEnabled
                      ? "Email enabled for eligible cycles" : "Disabled by the church email delivery setting"}
                  channel={currentData.defaults.availabilityEmailDeliveryEnabled ? "email" : "off"}
                  channelSource="shared church email delivery setting"
                  timing={`After the follow-up window (${effectiveForDraft?.followUpAfterDays ?? 3} days) plus ${effectiveForDraft?.leaderSummaryAfterDays ?? 3} days`}
                  timingUnsaved={effectiveForDraft?.followUpAfterDays !== savedEffectiveSettings?.followUpAfterDays ||
                    effectiveForDraft?.leaderSummaryAfterDays !== savedEffectiveSettings?.leaderSummaryAfterDays}
                  deliveryChecks={describeChannelDelivery("email", currentData)} />
                <NotificationPurposeSummary purpose="Draft-ready notice for leaders"
                  purposeStatus={!currentData.defaults.availabilityAutomationEnabled
                    ? "Paused because church-wide automation is off"
                    : currentData.defaults.availabilityEmailDeliveryEnabled && effectiveDraftPreparationEnabled
                      ? "Email enabled when eligible draft preparation completes"
                      : "Not active with the current automation and email settings"}
                  channel={currentData.defaults.availabilityEmailDeliveryEnabled ? "email" : "off"}
                  channelSource="shared church email delivery setting"
                  timing="When an eligible draft preparation completes; no fixed date is implied"
                  deliveryChecks={describeChannelDelivery("email", currentData)} />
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






            {saveError && !data ? <Button variant="tertiary" onClick={() => void load()}>Retry settings</Button> : null}

            </section>

            {!savedView && preview?.requestTiming?.eligible === false ? (
              <p role="status" className="text-sm text-amber-200">{preview.requestTiming.reason}</p>
            ) : null}
            <section id="scheduling-timeline" aria-labelledby="scheduling-timeline-heading" className="scroll-mt-20 space-y-3 border-t border-gray-700 pt-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="scheduling-timeline-heading" className="text-base font-semibold text-gray-100">Scheduling timeline - {periodName(periodId)}</h2>
                <p className="text-xs text-gray-400">{serviceTimeZone || "Church timezone unavailable"}</p>
              </div>
              {savedView ? (
                <div className="space-y-2">
                  <h3 className="font-semibold text-gray-100">Current saved cycle</h3>
                  <p className="text-sm text-gray-300">Saved execution time: {snapshot?.effectiveConfiguration.localExecutionTime || "not recorded"} - {snapshot?.serviceTimeZone || serviceTimeZone || "church timezone unavailable"}</p>
                  <Timeline plan={savedView} serviceTimeZone={snapshot?.serviceTimeZone || serviceTimeZone}
                    onAuthorizeCatchUp={canManageDefaults ? (action) => void authorizeCatchUp(action) : undefined}
                    onAuthorizePreparation={canManageDefaults ? (action) => void authorizePreparation(action) : undefined}
                    catchUpActionId={catchUpActionId} isSavedCycle mutationsDisabled={settingsControlsDisabled} />
                  <p className="text-xs text-gray-400">This cycle keeps its original settings and actions. Timing changes do not recalculate it. Delivery readiness and authorization are checked again for work that has not finished.</p>
                </div>
              ) : null}
              <div className="space-y-2 border-t border-gray-700 pt-3">
                <h3 className="font-semibold text-gray-100">Cycle timing preview</h3>
                <p className="text-sm text-gray-300">This preview reflects scheduling timing and the cycle-planning mode above. Notification channels and service-relative rules are shown separately in Notifications. Nothing is saved or scheduled by this preview; changes apply to a future cycle and never rewrite the saved cycle above.</p>
                {!teamId ? (
                  <p role="status" className="text-sm text-amber-200">Select a team to calculate its cycle timing preview. Church defaults can still be reviewed and saved across your church.</p>
                ) : preview ? <Timeline plan={preview} serviceTimeZone={preview.cycle.serviceTimeZone} /> : (
                  <div className="flex flex-wrap items-center gap-2">
                    <p role="status" className="text-sm text-gray-400">{loading ? "Loading saved scheduling settings..."
                      : timingValidationError ? "Fix the timing above to preview this cycle."
                        : previewState === "failed" ? previewError || "The cycle timing preview is unavailable."
                          : previewState === "ready" ? "No preview data was returned."
                            : "Calculating cycle timing..."}</p>
                    {previewState === "failed" ? (
                      <Button variant="tertiary" onClick={() => setPreviewRetryCount((count) => count + 1)}>Retry preview</Button>
                    ) : null}
                  </div>
                )}
              </div>
            </section>
            <SchedulingSettingsActionBar
              isDirty={isDirty}
              isSaving={saving}
              mutationsDisabled={settingsControlsDisabled}
              canSave={canSaveCurrentSettings}
              canDiscard={Boolean(currentData)}
              successMessage={saveSuccess}
              errorMessage={saveError}
              timingValidationError={timingValidationError}
              onSave={() => void save()}
              onDiscard={discardChanges}
              onReload={confirmReloadSavedSettings}
            />
          </div>
        )}
        </>
      );

  if (presentation === "summary" && !teamId) return null;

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
                ? "Publication status is not tracked in this cycle. Check the schedule workspace."
                : `Next: ${actionTitles[nextAction.actionType] || "automation action"}${actionDate ? ` · ${actionDate}` : ""} · ${getTimelineActionStatus(nextAction).toLowerCase()}.`}
            </p>
          ) : null}
          {!summaryLoading && summaryPlan && !nextAction ? <p className="text-xs text-gray-400">No upcoming automatic actions are shown. Check the schedules workspace for publication status.</p> : null}
          {!summaryLoading && !summaryError && !summaryPlan ? <p className="text-xs text-gray-400">No saved automation cycle for this period.</p> : null}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <TeamsNavigationLink path={`${settingsPath}#scheduling-timeline`} className="text-sm font-medium text-cyan-300 underline underline-offset-2">
            Open timeline
          </TeamsNavigationLink>
          <TeamsNavigationLink path={`${settingsPath}#schedule-automation`} className="text-sm font-medium text-cyan-300 underline underline-offset-2">
            Settings
          </TeamsNavigationLink>
          <TeamsNavigationLink path={`/teams-and-services/schedules?teamId=${encodeURIComponent(teamId)}&period=${encodeURIComponent(periodId)}`}
            className="text-sm font-medium text-cyan-300 underline underline-offset-2">
            Open schedule workspace
          </TeamsNavigationLink>
        </div>
      </section>
    );
  }

  return (
    <div className="flex w-full flex-col gap-5 text-gray-100">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-gray-700 pb-4">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-cyan-200">Teams and Services · {canManageDefaults && !teamId ? "Church defaults" : teamName || "Team"}</p>
          <h1 className="mt-1 text-xl font-semibold text-white sm:text-2xl">Scheduling automation</h1>
          <p className="mt-1 max-w-3xl text-sm leading-6 text-gray-300">Set when WorshipSync prepares availability requests and draft schedules, choose notification channels, and review this cycle. All dates use {serviceTimeZone || "the church timezone"}; publication always needs a leader.</p>
        </div>
        <TeamsNavigationLink path="/teams-and-services/schedules" className="inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium text-cyan-200 underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400">
          Back to schedules
        </TeamsNavigationLink>
      </header>

      <nav aria-label="Scheduling settings sections" className="flex flex-wrap gap-2 border-b border-gray-700 pb-3">
        <Link to={{ pathname: location.pathname, search: location.search, hash: "#schedule-automation" }} className="rounded-md px-3 py-2 text-sm font-medium text-gray-200 hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400">Scheduling automation</Link>
        <Link to={{ pathname: location.pathname, search: location.search, hash: "#notification-settings" }} className="rounded-md px-3 py-2 text-sm font-medium text-gray-200 hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400">Notifications</Link>
        <Link to={{ pathname: location.pathname, search: location.search, hash: "#scheduling-timeline" }} className="rounded-md px-3 py-2 text-sm font-medium text-gray-200 hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400">Scheduling timeline</Link>
      </nav>

      {settingsContent}
      <ConfirmDialog
        open={Boolean(pendingConfirmation && pendingConfirmation.ownerKey === ownerKey)}
        title={pendingConfirmation?.title}
        description={pendingConfirmation?.description}
        confirmLabel={pendingConfirmation?.confirmLabel || "Confirm"}
        destructive={pendingConfirmation?.destructive}
        busy={false}
        onCancel={() => setPendingConfirmation(null)}
        onConfirm={() => {
          const confirmation = pendingConfirmation;
          setPendingConfirmation(null);
          if (confirmation?.ownerKey !== ownerKeyRef.current) return;
          confirmation.onConfirm();
        }}
      />
    </div>
  );
};

export default SchedulingAutomationPanel;
