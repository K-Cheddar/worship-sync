import { serviceDateTimeInTimeZone } from "../shared/teamScheduleOccurrences.ts";
import { publishedScheduleNotificationChannelIncludes, resolveAssignmentNotificationChannel } from "./schedulingCycles.js";

export const UPCOMING_SERVICE_REMINDER_RECOVERY_WINDOW_MS = 72 * 60 * 60 * 1000;

const validDate = (value) => {
  const date = String(value || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
};

export const addChurchCalendarDays = (date, amount) => {
  if (!validDate(date) || !Number.isInteger(amount)) return "";
  const [year, month, day] = date.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + amount));
  return `${String(shifted.getUTCFullYear()).padStart(4, "0")}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
};

/** Resolve the saved church-local wall time. DST gaps are held for review; folds use the shared earlier-instant rule. */
export const upcomingServiceReminderDueAt = ({ serviceDate, leadDays, localTime = "09:00", timeZone }) => {
  if (!validDate(serviceDate) || !Number.isInteger(leadDays) || leadDays < 1 || leadDays > 14 ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(localTime || "")) || !timeZone) return null;
  const dueDate = addChurchCalendarDays(serviceDate, -leadDays);
  const instant = dueDate ? serviceDateTimeInTimeZone(dueDate, localTime, timeZone) : null;
  return instant && Number.isFinite(instant.getTime()) ? instant.toISOString() : null;
};

/** The last instant at which a new provider call may be authorized. */
export const upcomingServiceReminderDeliveryDeadlineAt = ({ dueAt, serviceStartAt }) => {
  const due = Date.parse(dueAt || "");
  if (!Number.isFinite(due)) return "";
  const recoveryDeadline = due + UPCOMING_SERVICE_REMINDER_RECOVERY_WINDOW_MS;
  const serviceStart = Date.parse(serviceStartAt || "");
  return new Date(Number.isFinite(serviceStart) ? Math.min(recoveryDeadline, serviceStart) : recoveryDeadline).toISOString();
};

/** Window boundaries are exclusive for initiating a new provider request. */
export const upcomingServiceReminderDeliveryWindowOpen = ({ dueAt, serviceStartAt, now }) => {
  const current = now instanceof Date ? now.getTime() : Date.parse(now || "");
  const deadline = Date.parse(upcomingServiceReminderDeliveryDeadlineAt({ dueAt, serviceStartAt }));
  return Number.isFinite(current) && Number.isFinite(deadline) && current < deadline &&
    current < (Number.isFinite(Date.parse(serviceStartAt || "")) ? Date.parse(serviceStartAt) : Number.POSITIVE_INFINITY);
};

const laterBoundary = (values) => {
  const valid = values.map((value) => Date.parse(value || "")).filter(Number.isFinite);
  return valid.length === values.length ? new Date(Math.max(...valid)).toISOString() : "";
};

export const resolveUpcomingServiceReminderAuthorization = ({ defaults, override, dueAt }) => {
  const mode = override?.automaticUpcomingServiceRemindersMode || "inherit";
  const enabled = mode !== "disabled";
  const leadDays = mode === "customize"
    ? Number(override.automaticUpcomingServiceReminderAfterDays)
    : Number(defaults?.settings?.upcomingServiceReminderAfterDays ?? 7);
  const reminderBoundary = defaults?.automaticUpcomingServiceRemindersActivatedAt || "";
  const teamBoundary = enabled
    ? (override?.automaticUpcomingServiceRemindersActivatedAt || reminderBoundary)
    : "";
  const masterBoundary = defaults?.availabilityAutomationActivatedAt || "";
  const selectedChannel = resolveAssignmentNotificationChannel({ defaults, override, purpose: "upcoming_service_reminder" });
  const selectedChannels = {
    email: publishedScheduleNotificationChannelIncludes(selectedChannel, "email") && defaults?.availabilityEmailDeliveryEnabled === true,
    sms: publishedScheduleNotificationChannelIncludes(selectedChannel, "sms") && defaults?.automaticSmsDeliveryEnabled === true &&
      Boolean(defaults?.automaticSmsDeliveryAuthorizedBy),
  };
  const emailBoundary = selectedChannels.email ? defaults?.availabilityEmailDeliveryActivatedAt || "" : "";
  const smsBoundary = selectedChannels.sms ? defaults?.automaticSmsDeliveryActivatedAt || "" : "";
  const activationBoundaryAt = laterBoundary([reminderBoundary, masterBoundary, teamBoundary,
    ...(emailBoundary ? [emailBoundary] : []), ...(smsBoundary ? [smsBoundary] : [])]);
  const validLead = Number.isInteger(leadDays) && leadDays >= 1 && leadDays <= 14;
  const gatesEnabled = defaults?.automaticUpcomingServiceRemindersEnabled === true &&
    defaults?.availabilityAutomationEnabled === true && enabled && (selectedChannels.email || selectedChannels.sms);
  const due = Date.parse(dueAt || "");
  const boundary = Date.parse(activationBoundaryAt || "");
  return {
    eligible: gatesEnabled && validLead && Number.isFinite(due) && Number.isFinite(boundary) && due >= boundary,
    enabled,
    leadDays,
    mode,
    activationBoundaryAt,
    reminderBoundary,
    masterBoundary,
    emailBoundary,
    smsBoundary,
    selectedChannels,
    channelSettingsRevision: Number(defaults?.upcomingServiceReminderNotificationChannelRevision || 0),
    teamChannelSettingsRevision: Number(override?.upcomingServiceReminderNotificationChannelRevision || 0),
    teamBoundary,
    reason: !gatesEnabled ? "Upcoming service reminders are disabled for this church or team, or no authorized delivery channel is selected." :
      !validLead ? "Upcoming service reminder timing is invalid." :
        !activationBoundaryAt || !Number.isFinite(due) || due < boundary
          ? "The reminder due time predates its current activation boundary." : null,
  };
};

/** Keep related automatic email at least 24 hours apart where the service window allows it. */
export const evaluateUpcomingServiceReminderSpacing = ({ acceptedAt, now, serviceStartAt, minimumSpacingMs = 24 * 60 * 60 * 1000 }) => {
  const accepted = Date.parse(acceptedAt || "");
  const current = now instanceof Date ? now.getTime() : Date.parse(now || "");
  const serviceStart = Date.parse(serviceStartAt || "");
  if (!Number.isFinite(accepted) || !Number.isFinite(current) || !Number.isFinite(serviceStart) ||
      current - accepted >= minimumSpacingMs) return { eligible: true, retryAt: null, suppressed: false };
  if (serviceStart - current <= minimumSpacingMs) return { eligible: false, retryAt: null, suppressed: true };
  return { eligible: false, retryAt: new Date(accepted + minimumSpacingMs).toISOString(), suppressed: false };
};
