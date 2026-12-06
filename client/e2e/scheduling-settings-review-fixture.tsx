import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import SchedulingSettingsPage from "../src/pages/Teams/pages/SchedulingSettingsPage";
import { TeamsNavigationGuardProvider } from "../src/pages/Teams/TeamsNavigationGuardContext";
import "../src/index.css";

const query = new URLSearchParams(window.location.search);
const teamId = "team-main";
const allTeams = [
  { teamId, churchId: "review-church", name: "Worship Team", memberIds: [] },
  { teamId: "team-media", churchId: "review-church", name: "Media Team", memberIds: [] },
];
const teams = query.get("teams") === "none" ? [] : query.get("teams") === "single" ? allTeams.slice(0, 1) : allTeams;
const settings = {
  frequency: "monthly",
  preparationDay: 20,
  availabilityRequestLeadDays: 14,
  followUpAfterDays: 3,
  leaderSummaryAfterDays: 3,
  availabilityResponseLeadDays: 3,
  assignmentConfirmationFollowUpAfterDays: 3,
  upcomingServiceReminderAfterDays: 7,
  localExecutionTime: "09:00",
  publicationPolicy: "manual",
};
const defaults = {
  settingsId: "review-defaults",
  churchId: "review-church",
  teamId: null,
  scopeType: "church_defaults",
  settings,
  revision: 4,
  availabilityAutomationEnabled: true,
  availabilityFormCreationEnabled: true,
  availabilityEmailDeliveryEnabled: true,
  automaticDraftPreparationEnabled: true,
  automaticPublishedScheduleNotificationsEnabled: true,
  publishedScheduleNotificationChannel: "email",
  availabilityRequestNotificationChannel: "email",
  availabilityFollowUpNotificationChannel: "email",
  automaticAssignmentConfirmationFollowUpsEnabled: true,
  assignmentConfirmationFollowUpNotificationChannel: "email",
  automaticUpcomingServiceRemindersEnabled: true,
  upcomingServiceReminderNotificationChannel: "email",
  automaticSmsDeliveryEnabled: false,
  automaticSmsDeliveryAuthorizedBy: null,
};
const override = {
  settingsId: "review-team-override",
  churchId: "review-church",
  teamId,
  scopeType: "team_override",
  mode: query.get("scenario") === "disabled" ? "disabled" : "inherit",
  settings: null,
  revision: 2,
  automaticDraftPreparationMode: "inherit",
  publishedScheduleNotificationChannelMode: "inherit",
  availabilityRequestNotificationChannelMode: "inherit",
  availabilityFollowUpNotificationChannelMode: "inherit",
  automaticAssignmentConfirmationFollowUpsMode: query.get("scenario") === "disabled" ? "disabled" : "inherit",
  assignmentConfirmationFollowUpNotificationChannelMode: "inherit",
  automaticUpcomingServiceRemindersMode: "inherit",
  upcomingServiceReminderNotificationChannelMode: "inherit",
};
const savedCycle = {
  cycleId: "review-cycle-saved",
  churchId: "review-church",
  scopeType: "team",
  teamId,
  periodId: "2027-01",
  periodStart: "2027-01-01",
  periodEnd: "2027-01-31",
  serviceTimeZone: "America/New_York",
  configurationRevision: "church:4",
  effectiveConfiguration: { ...settings, localExecutionTime: "08:00" },
  lifecycleState: "planned",
  automationEnabled: true,
  publicationPolicy: "manual",
  availabilityFormIds: [],
  scheduleIds: ["review-schedule"],
  plannedActionIds: ["saved-prepare", "saved-manual"],
  deadlines: {},
  schemaVersion: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};
const action = (actionId: string, actionType: string, localDate: string | null, state = "planned") => ({
  actionId,
  id: actionId,
  cycleId: "review-cycle-saved",
  churchId: "review-church",
  teamId,
  periodId: "2027-01",
  actionType,
  localDate,
  localTime: localDate ? "09:00" : null,
  serviceTimeZone: "America/New_York",
  dueAt: localDate ? `${localDate}T14:00:00.000Z` : null,
  state,
  enabled: true,
  relatedFormId: null,
  relatedScheduleId: actionType === "prepare_schedule_draft" ? "review-schedule" : null,
  configurationRevision: "church:4",
  idempotencyKey: actionId,
  cancelReason: null,
  supersededByActionId: null,
  attemptCount: 0,
  claimedAt: null,
  claimExpiresAt: null,
  lastAttemptAt: null,
  completedAt: state === "completed" ? "2026-12-20T14:00:00.000Z" : null,
  lastError: null,
  result: state === "completed" ? { serviceOccurrencesConsidered: 4, filledPositions: 7, requiredPositions: 8, unfilledPositions: 1, scheduleId: "review-schedule" } : null,
  schemaVersion: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
});
const savedActions = [
  action("saved-prepare", "prepare_schedule_draft", "2026-12-20", "completed"),
  action("saved-manual", "manual_review_and_publish", null, "manual"),
];
const fixture = {
  teams,
  defaults: { ...defaults, ...(query.get("scenario") === "disabled" ? { automaticAssignmentConfirmationFollowUpsEnabled: false } : {}) },
  override,
  savedCycle,
  savedActions,
  saveMode: query.get("save") || "ok",
  smsMessagingReady: false,
  smsMessagingReadinessMessage: "Text message setup has not been completed for this review fixture.",
  smsServerGateEnabled: false,
  smsServerGateReadinessMessage: "Automatic texting is disabled in this review fixture.",
};
Object.assign(window, { __schedulingSettingsReview: fixture });

const Shell = () => (
  <HashRouter>
    <TeamsNavigationGuardProvider>
      <div className="min-h-screen bg-gray-950 text-gray-100 [--teams-bottom-navigation-height:calc(57px_+_env(safe-area-inset-bottom))] max-lg:pb-[var(--teams-bottom-navigation-height)] lg:[--teams-bottom-navigation-height:0px]">
        <SchedulingSettingsPage />
        <nav aria-label="Mobile workspace navigation" data-testid="mobile-workspace-navigation"
          className="fixed inset-x-0 bottom-0 z-30 flex h-[var(--teams-bottom-navigation-height)] items-center justify-center border-t border-gray-800 bg-gray-950 pb-[env(safe-area-inset-bottom)] lg:hidden">
          Schedule
        </nav>
      </div>
    </TeamsNavigationGuardProvider>
  </HashRouter>
);

createRoot(document.getElementById("root")!).render(<Shell />);
