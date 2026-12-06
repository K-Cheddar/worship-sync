import { act, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import {
  getSchedulingAutomation,
  getSchedulingCycle,
  previewSchedulingCycle,
  authorizeSchedulingEmailCatchUp,
  authorizeSchedulingDraftPreparation,
  saveChurchSchedulingDefaults,
  setAvailabilityAutomation,
  setAvailabilityEmailDelivery,
  setAutomaticPublishedScheduleNotifications,
  setAutomaticSmsDeliveryAuthorization,
  saveTeamSchedulingOverride,
  setAssignmentConfirmationFollowUps,
  setUpcomingServiceReminders,
  type SchedulingAutomationResponse,
} from "../../../api/auth";
import type {
  SchedulingCycleAction,
  SchedulingCycleRecord,
} from "../../../api/authTypes";
import SchedulingAutomationPanel from "./SchedulingAutomationPanel";
import { TeamsNavigationGuardProvider } from "../TeamsNavigationGuardContext";

jest.mock("../../../api/auth", () => ({
  getSchedulingAutomation: jest.fn(),
  getSchedulingCycle: jest.fn(),
  previewSchedulingCycle: jest.fn(),
  saveChurchSchedulingDefaults: jest.fn(),
  setAvailabilityAutomation: jest.fn(),
  setAvailabilityEmailDelivery: jest.fn(),
  setAutomaticPublishedScheduleNotifications: jest.fn(),
  setAutomaticSmsDeliveryAuthorization: jest.fn(),
  saveTeamSchedulingOverride: jest.fn(),
  setAssignmentConfirmationFollowUps: jest.fn(),
  setUpcomingServiceReminders: jest.fn(),
  authorizeSchedulingEmailCatchUp: jest.fn(),
  authorizeSchedulingDraftPreparation: jest.fn(),
}));

const settings = {
  frequency: "monthly" as const,
  preparationDay: 24,
  availabilityRequestLeadDays: 14,
  followUpAfterDays: 3,
  leaderSummaryAfterDays: 3,
  availabilityResponseLeadDays: 3 as const,
  upcomingServiceReminderAfterDays: 7,
  localExecutionTime: "09:00",
  publicationPolicy: "manual" as const,
};

const cycle: SchedulingCycleRecord = {
  cycleId: "cycle-1",
  churchId: "church-1",
  scopeType: "team",
  teamId: "team-1",
  periodId: "2026-12",
  periodStart: "2026-12-01",
  periodEnd: "2026-12-31",
  serviceTimeZone: "America/New_York",
  configurationRevision: "church:1",
  effectiveConfiguration: settings,
  lifecycleState: "planned",
  automationEnabled: false,
  publicationPolicy: "manual",
  availabilityFormIds: [],
  scheduleIds: [],
  plannedActionIds: ["action-request", "action-manual"],
  deadlines: {
    preparation: { localDate: "2026-11-24", localTime: "09:00", dueAt: "2026-11-24T14:00:00.000Z" },
    availabilityRequest: { localDate: "2026-11-10", localTime: "09:00", dueAt: "2026-11-10T14:00:00.000Z" },
    availabilityFollowUp: { localDate: "2026-11-13", localTime: "09:00", dueAt: "2026-11-13T14:00:00.000Z" },
    leaderSummary: { localDate: "2026-11-16", localTime: "09:00", dueAt: "2026-11-16T14:00:00.000Z" },
    availabilityResponse: { localDate: "2026-11-21", localTime: "09:00", dueAt: "2026-11-21T14:00:00.000Z" },
  },
  schemaVersion: 1,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
};

const actions: SchedulingCycleAction[] = [
  {
    actionId: "action-request", id: "availability_request", cycleId: "cycle-1", churchId: "church-1",
    teamId: "team-1", periodId: "2026-12", actionType: "availability_request", localDate: "2026-11-10",
    localTime: "09:00", serviceTimeZone: "America/New_York", dueAt: "2026-11-10T14:00:00.000Z",
    state: "planned", enabled: false, relatedFormId: null, relatedScheduleId: null,
    configurationRevision: "church:1", idempotencyKey: "action-request", cancelReason: null,
    supersededByActionId: null, attemptCount: 0, claimedAt: null, claimExpiresAt: null,
    lastAttemptAt: null, completedAt: null, lastError: null, result: null, schemaVersion: 1,
    createdAt: cycle.createdAt, updatedAt: cycle.updatedAt,
  },
  {
    actionId: "action-deadline", id: "availability_response_deadline", cycleId: "cycle-1", churchId: "church-1",
    teamId: "team-1", periodId: "2026-12", actionType: "availability_response_deadline", localDate: "2026-11-21",
    localTime: null, serviceTimeZone: "America/New_York", dueAt: "2026-11-22T05:00:00.000Z",
    state: "planned", enabled: false, relatedFormId: null, relatedScheduleId: null,
    configurationRevision: "church:1", idempotencyKey: "action-deadline", cancelReason: null,
    supersededByActionId: null, attemptCount: 0, claimedAt: null, claimExpiresAt: null,
    lastAttemptAt: null, completedAt: null, lastError: null, result: null, schemaVersion: 1,
    createdAt: cycle.createdAt, updatedAt: cycle.updatedAt,
  },
  {
    actionId: "action-manual", id: "manual_review_and_publish", cycleId: "cycle-1", churchId: "church-1",
    teamId: "team-1", periodId: "2026-12", actionType: "manual_review_and_publish", localDate: null,
    localTime: null, serviceTimeZone: "America/New_York", dueAt: null, state: "manual", enabled: false,
    relatedFormId: null, relatedScheduleId: null, configurationRevision: "church:1",
    idempotencyKey: "action-manual", cancelReason: null, supersededByActionId: null,
    attemptCount: 0, claimedAt: null, claimExpiresAt: null, lastAttemptAt: null, completedAt: null,
    lastError: null, result: null, schemaVersion: 1, createdAt: cycle.createdAt, updatedAt: cycle.updatedAt,
  },
];

const response = (savedCycle: SchedulingCycleRecord | null = null): SchedulingAutomationResponse => ({
  success: true,
  churchId: "church-1",
  team: { teamId: "team-1", name: "Music" },
  serviceTimeZone: "America/New_York",
  defaults: {
    settingsId: "defaults-1", churchId: "church-1", teamId: null,
    scopeType: "church_defaults", settings, revision: 1,
    availabilityAutomationEnabled: false,
    availabilityFormCreationEnabled: false,
    availabilityEmailDeliveryEnabled: false,
    automaticPublishedScheduleNotificationsEnabled: false,
    automaticUpcomingServiceRemindersEnabled: false,
  },
  override: {
    settingsId: "override-1", churchId: "church-1", teamId: "team-1",
    scopeType: "team_override", mode: "inherit", settings: null, revision: 0,
  },
  effective: {
    mode: "inherit", enabled: true, settings, configurationRevision: "church:1", source: "church",
  },
  savedCycle,
  savedActions: savedCycle ? actions : [],
});

const PanelHarness = ({ teamId = "team-1", presentation = "page" }: {
  teamId?: string;
  presentation?: "page" | "summary";
}) => (
  <MemoryRouter>
    <TeamsNavigationGuardProvider>
      <SchedulingAutomationPanel
        churchId="church-1"
        teamId={teamId}
        teamName={teamId === "team-2" ? "Media" : "Music"}
        periodId="2026-12"
        existingScheduleStatus="No saved schedule for this period."
        serviceTimeZone="America/New_York"
        canManageTeam
        canManageDefaults
        presentation={presentation}
      />
    </TeamsNavigationGuardProvider>
  </MemoryRouter>
);

const renderPanel = (data: SchedulingAutomationResponse = response()) => {
  jest.mocked(getSchedulingAutomation).mockResolvedValue(data);
  jest.mocked(getSchedulingCycle).mockResolvedValue({ success: true, savedCycle: null, savedActions: [] });
  jest.mocked(previewSchedulingCycle).mockResolvedValue({
    success: true,
    preview: { cycle, actions, requestTiming: { eligible: true, status: "scheduled", reason: null } },
    savedCycle: null,
    isUnsavedPreview: true,
  });
  jest.mocked(saveChurchSchedulingDefaults).mockResolvedValue({ success: true, defaults: data.defaults });
  jest.mocked(setAvailabilityAutomation).mockResolvedValue({
    success: true,
    defaults: response().defaults,
    activationImpact: {
      churchWide: true, selectedTeamId: "team-1", selectedPeriodId: "2026-12",
      selectedPeriodStarted: false, upcomingActions: [], notificationDeliveryEnabled: false,
    },
  });
  jest.mocked(setAvailabilityEmailDelivery).mockResolvedValue({
    success: true, defaults: { ...response().defaults, availabilityEmailDeliveryEnabled: true },
    availabilitySmsDeliveryEnabled: false,
  });
  jest.mocked(setAutomaticPublishedScheduleNotifications).mockResolvedValue({
    success: true,
    defaults: { ...data.defaults, automaticPublishedScheduleNotificationsEnabled: true },
    availabilitySmsDeliveryEnabled: false,
  });
  jest.mocked(setAutomaticSmsDeliveryAuthorization).mockResolvedValue({
    success: true, defaults: { ...data.defaults, automaticSmsDeliveryEnabled: true },
  });
  jest.mocked(setAssignmentConfirmationFollowUps).mockResolvedValue({ success: true,
    defaults: { ...data.defaults, automaticAssignmentConfirmationFollowUpsEnabled: true } });
  jest.mocked(setUpcomingServiceReminders).mockResolvedValue({ success: true,
    defaults: { ...data.defaults, automaticUpcomingServiceRemindersEnabled: true,
      automaticUpcomingServiceRemindersActivatedAt: "2026-12-01T14:00:00.000Z" } });
  jest.mocked(saveTeamSchedulingOverride).mockResolvedValue({ success: true,
    override: { ...data.override!, revision: (data.override?.revision || 0) + 1 } });
  jest.mocked(authorizeSchedulingEmailCatchUp).mockResolvedValue({ success: true, action: actions[0] });
  jest.mocked(authorizeSchedulingDraftPreparation).mockResolvedValue({ success: true, action: actions[0] });
  return render(<PanelHarness />);
};

beforeEach(() => jest.clearAllMocks());

it("previews unsaved church defaults without saving a cycle or triggering scheduling actions", async () => {
  const interaction = userEvent.setup();
  renderPanel();


  const preparationDay = await screen.findByRole("spinbutton", { name: "Prepare the schedule by day" });
  await interaction.clear(preparationDay);
  await interaction.type(preparationDay, "20");
  const responseDeadline = await screen.findByRole("spinbutton", { name: "Availability response deadline lead days" });
  await interaction.clear(responseDeadline);
  await interaction.type(responseDeadline, "5");

  await waitFor(() => expect(previewSchedulingCycle).toHaveBeenLastCalledWith("church-1", expect.objectContaining({
    teamId: "team-1",
    periodId: "2026-12",
    draftDefaults: expect.objectContaining({ preparationDay: 20, availabilityResponseLeadDays: 5 }),
  })));
  const timeline = within(screen.getByRole("list", { name: "Scheduling timeline" }));
  expect(await timeline.findByText("Request availability")).toBeInTheDocument();
  expect(timeline.getAllByText("Disabled")).toHaveLength(2);
  expect(timeline.getByText(/Manual.*review and publish/)).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: /initial request/ })).toHaveTextContent("Off");
  expect(timeline.getByText(/Respond through November 21, 2026/)).toBeInTheDocument();
  expect(saveChurchSchedulingDefaults).not.toHaveBeenCalled();
  expect(setAvailabilityAutomation).not.toHaveBeenCalled();
  expect(setAutomaticPublishedScheduleNotifications).not.toHaveBeenCalled();
});

it("requires explicit church confirmation to select email for newly published schedules", async () => {
  const interaction = userEvent.setup();
  const confirm = jest.spyOn(window, "confirm").mockReturnValue(true);
  const current = response();
  const enabledDefaults = {
    ...current.defaults,
    availabilityAutomationEnabled: true,
    availabilityEmailDeliveryEnabled: true,
  };
  renderPanel({ ...current, defaults: enabledDefaults });

  await interaction.click(await screen.findByRole("combobox", { name: /Church published schedule channel/ }));
  await interaction.click(await screen.findByRole("option", { name: "Email" }));

  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("new publications only"));
  await waitFor(() => expect(setAutomaticPublishedScheduleNotifications).toHaveBeenCalledWith("church-1", {
    channel: "email", revision: 1, confirmed: true,
  }));
  expect(setAvailabilityEmailDelivery).not.toHaveBeenCalled();
  confirm.mockRestore();
});

it("shows messaging readiness and keeps channel selection separate from church texting authorization", async () => {
  const interaction = userEvent.setup();
  const confirm = jest.spyOn(window, "confirm").mockReturnValue(true);
  const current = response();
  const smsDefaults = {
    ...current.defaults,
    publishedScheduleNotificationChannel: "sms" as const,
    publishedScheduleNotificationChannelRevision: 1,
    automaticSmsDeliveryEnabled: false,
    revision: 2,
  };
  renderPanel({ ...current,
    smsMessagingReady: false,
    smsMessagingReadinessMessage: "Church SMS messaging is not configured and ready.",
    smsServerGateEnabled: false,
    smsServerGateReadinessMessage: "The SCHEDULING_AUTOMATION_SMS_ENABLED server gate is off.",
  });
  jest.mocked(setAutomaticPublishedScheduleNotifications).mockResolvedValue({
    success: true, defaults: smsDefaults, availabilitySmsDeliveryEnabled: false,
  });
  jest.mocked(setAutomaticSmsDeliveryAuthorization).mockResolvedValue({
    success: true, defaults: { ...smsDefaults, automaticSmsDeliveryEnabled: true, revision: 3 },
  });

  await interaction.click(await screen.findByRole("combobox", { name: /Church published schedule channel/ }));
  await interaction.click(await screen.findByRole("option", { name: "Text message" }));

  await waitFor(() => expect(setAutomaticPublishedScheduleNotifications).toHaveBeenCalledWith("church-1", {
    channel: "sms", revision: 1, confirmed: true,
  }));
  const readiness = await screen.findByLabelText("Notification readiness");
  expect(readiness).toHaveTextContent("administrator authorization required; text message setup required; automatic texting temporarily unavailable");
  expect(await screen.findByRole("button", { name: "Authorize automatic texting" })).toBeInTheDocument();

  await interaction.click(await screen.findByRole("button", { name: "Authorize automatic texting" }));
  await waitFor(() => expect(setAutomaticSmsDeliveryAuthorization).toHaveBeenCalledWith("church-1", {
    enabled: true, revision: 2, confirmed: true,
  }));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("does not select a channel"));
  confirm.mockRestore();
});

it("saves independent availability SMS channel choices without granting SMS authorization", async () => {
  const interaction = userEvent.setup();
  const confirm = jest.spyOn(window, "confirm").mockReturnValue(true);
  const current = response();
  renderPanel({ ...current, defaults: { ...current.defaults, availabilityAutomationEnabled: true } });


  await interaction.click(await screen.findByRole("combobox", { name: /initial request/ }));
  await interaction.click(await screen.findByRole("option", { name: "Text message" }));
  await interaction.click(await screen.findByRole("combobox", { name: /Church availability follow-up channel/ }));
  await interaction.click(await screen.findByRole("option", { name: "Email and text messages" }));
  await interaction.click(await screen.findByRole("button", { name: "Save changes" }));

  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("does not authorize delivery"));
  await waitFor(() => expect(saveChurchSchedulingDefaults).toHaveBeenCalledWith("church-1", expect.objectContaining({
    availabilityRequestNotificationChannel: "sms",
    availabilityFollowUpNotificationChannel: "both",
    revision: 1,
  })));
  expect(setAutomaticSmsDeliveryAuthorization).not.toHaveBeenCalled();
  expect(setAvailabilityEmailDelivery).not.toHaveBeenCalled();
  confirm.mockRestore();
});

it("saves church follow-up and reminder SMS channels without activation or authorization", async () => {
  const interaction = userEvent.setup();
  const confirm = jest.spyOn(window, "confirm").mockReturnValue(true);
  renderPanel();


  await interaction.click(await screen.findByRole("combobox", { name: /Church assignment confirmation follow-up channel/ }));
  await interaction.click(await screen.findByRole("option", { name: "Text message" }));
  await interaction.click(await screen.findByRole("combobox", { name: /Church upcoming service reminder channel/ }));
  await interaction.click(await screen.findByRole("option", { name: "Email and text messages" }));
  await interaction.click(await screen.findByRole("button", { name: "Save changes" }));

  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("does not authorize delivery"));
  await waitFor(() => expect(saveChurchSchedulingDefaults).toHaveBeenCalledWith("church-1", expect.objectContaining({
    assignmentConfirmationFollowUpNotificationChannel: "sms",
    upcomingServiceReminderNotificationChannel: "both",
  })));
  expect(setAssignmentConfirmationFollowUps).not.toHaveBeenCalled();
  expect(setUpcomingServiceReminders).not.toHaveBeenCalled();
  expect(setAutomaticSmsDeliveryAuthorization).not.toHaveBeenCalled();
  expect(setAvailabilityEmailDelivery).not.toHaveBeenCalled();
  confirm.mockRestore();
});

it("saves team follow-up and reminder channel overrides independently", async () => {
  const interaction = userEvent.setup();
  const confirm = jest.spyOn(window, "confirm").mockReturnValue(true);
  renderPanel();

  await interaction.click(await screen.findByRole("combobox", { name: /^Settings/ }));
  await interaction.click(await screen.findByRole("option", { name: "This team" }));

  await interaction.click(await screen.findByRole("combobox", { name: /Assignment follow-up channel/ }));
  await interaction.click(await screen.findByRole("option", { name: "Text message" }));
  await interaction.click(await screen.findByRole("combobox", { name: /Upcoming reminder channel/ }));
  await interaction.click(await screen.findByRole("option", { name: "Email and text messages" }));
  await interaction.click(await screen.findByRole("button", { name: "Save changes" }));

  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("does not authorize delivery"));
  await waitFor(() => expect(saveTeamSchedulingOverride).toHaveBeenCalledWith("church-1", "team-1",
    expect.objectContaining({
      assignmentConfirmationFollowUpNotificationChannelMode: "override",
      assignmentConfirmationFollowUpNotificationChannel: "sms",
      upcomingServiceReminderNotificationChannelMode: "override",
      upcomingServiceReminderNotificationChannel: "both",
    })));
  expect(setAssignmentConfirmationFollowUps).not.toHaveBeenCalled();
  expect(setUpcomingServiceReminders).not.toHaveBeenCalled();
  expect(setAutomaticSmsDeliveryAuthorization).not.toHaveBeenCalled();
  confirm.mockRestore();
});

it("requires church confirmation and saves customized team follow-up timing", async () => {
  const interaction = userEvent.setup();
  const confirm = jest.spyOn(window, "confirm").mockReturnValue(true);
  const current = response();
  const enabledDefaults = {
    ...current.defaults,
    availabilityAutomationEnabled: true,
    availabilityEmailDeliveryEnabled: true,
    assignmentConfirmationFollowUpNotificationChannel: "email" as const,
  };
  renderPanel({ ...current, defaults: enabledDefaults });

  await interaction.click(await screen.findByRole("button", { name: "Enable follow-ups" }));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("new eligible deliveries"));
  await waitFor(() => expect(setAssignmentConfirmationFollowUps).toHaveBeenCalledWith("church-1", {
    enabled: true, revision: 1, confirmed: true,
  }));

  await interaction.click(await screen.findByRole("combobox", { name: /^Settings/ }));
  await interaction.click(await screen.findByRole("option", { name: "This team" }));
  await interaction.click(await screen.findByRole("combobox", { name: /Assignment confirmation follow-ups/ }));
  await interaction.click(await screen.findByRole("option", { name: "Customize timing" }));
  const days = await screen.findByRole("spinbutton", { name: "Team assignment confirmation follow-up days" });
  await interaction.clear(days);
  await interaction.type(days, "7");
  await interaction.click(await screen.findByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(saveTeamSchedulingOverride).toHaveBeenCalledWith("church-1", "team-1",
    expect.objectContaining({
      automaticAssignmentConfirmationFollowUpsMode: "customize",
      automaticAssignmentConfirmationFollowUpAfterDays: 7,
    })));
  confirm.mockRestore();
});

it("requires church confirmation and enables only upcoming service reminders", async () => {
  const interaction = userEvent.setup();
  const confirm = jest.spyOn(window, "confirm").mockReturnValue(true);
  const current = response();
  const enabledDefaults = { ...current.defaults, availabilityAutomationEnabled: true,
    availabilityEmailDeliveryEnabled: true, upcomingServiceReminderNotificationChannel: "email" as const,
    settings: { ...settings, upcomingServiceReminderAfterDays: 7 } };
  const updatedDefaults = { ...enabledDefaults, settings: { ...settings, upcomingServiceReminderAfterDays: 5 } };
  renderPanel({ ...current, defaults: enabledDefaults });
  jest.mocked(getSchedulingAutomation).mockResolvedValueOnce({ ...current, defaults: enabledDefaults })
    .mockResolvedValue({ ...current, defaults: updatedDefaults });
  jest.mocked(saveChurchSchedulingDefaults).mockResolvedValue({ success: true, defaults: updatedDefaults });

  const leadDays = await screen.findByRole("spinbutton", { name: "Upcoming service reminder lead days" });
  await interaction.clear(leadDays);
  await interaction.type(leadDays, "5");
  await interaction.click(await screen.findByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(saveChurchSchedulingDefaults).toHaveBeenCalledWith("church-1", {
    assignmentConfirmationFollowUpNotificationChannel: "off",
    availabilityRequestNotificationChannel: "email",
    availabilityFollowUpNotificationChannel: "email",
    settings: updatedDefaults.settings, revision: 1,
    upcomingServiceReminderNotificationChannel: "email",
  }));
  await interaction.click(await screen.findByRole("button", { name: "Enable reminders" }));

  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("5 calendar days before each eligible service"));
  await waitFor(() => expect(setUpcomingServiceReminders).toHaveBeenCalledWith("church-1", {
    enabled: true, revision: 1, confirmed: true,
  }));
  expect(setAutomaticPublishedScheduleNotifications).not.toHaveBeenCalled();
  expect(setAssignmentConfirmationFollowUps).not.toHaveBeenCalled();
  confirm.mockRestore();
});

it("saves team reminder timing without loading activity history", async () => {
  const interaction = userEvent.setup();
  const current = response();
  renderPanel({ ...current, upcomingServiceReminderSummary: {
    windowDays: 30, truncated: false, nextDueAt: "2026-12-05T14:00:00.000Z",
    queuedMessageCount: 3, queuedRecipientCount: 3, queuedAssignmentCount: 5,
    providerAcceptedMessageCount: 2, providerAcceptedAssignmentCount: 4,
    suppressedMessageCount: 1, suppressedAssignmentCount: 2,
    retryableMessageCount: 1, uncertainMessageCount: 0,
    commonReasons: [{ reason: "The volunteer responded before dispatch.", count: 1 }],
  } });

  await interaction.click(await screen.findByRole("combobox", { name: /^Settings/ }));
  await interaction.click(await screen.findByRole("option", { name: "This team" }));
  await interaction.click(await screen.findByRole("combobox", { name: /Upcoming service reminders/ }));
  await interaction.click(await screen.findByRole("option", { name: "Customize timing" }));
  const leadDays = await screen.findByRole("spinbutton", { name: "Team upcoming service reminder days" });
  await interaction.clear(leadDays);
  await interaction.type(leadDays, "4");
  expect(screen.queryByLabelText("Upcoming service reminder activity")).not.toBeInTheDocument();
  expect(getSchedulingAutomation).toHaveBeenCalledWith("church-1", {
    teamId: "team-1", periodId: "2026-12", includeActivity: false,
  });
  await interaction.click(await screen.findByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(saveTeamSchedulingOverride).toHaveBeenCalledWith("church-1", "team-1",
    expect.objectContaining({ automaticUpcomingServiceRemindersMode: "customize",
      automaticUpcomingServiceReminderAfterDays: 4 })));
  expect(setUpcomingServiceReminders).not.toHaveBeenCalled();
});

it("explains invalid availability timing before save and prevents the request", async () => {
  const interaction = userEvent.setup();
  renderPanel();
  const requestLeadDays = await screen.findByRole("spinbutton", { name: "Availability request lead days" });
  await interaction.clear(requestLeadDays);
  await interaction.type(requestLeadDays, "9");
  expect(await screen.findByRole("alert")).toHaveTextContent(/at least 10 days before preparation/i);
  expect(await screen.findByRole("button", { name: "Save changes" })).toBeDisabled();
  expect(saveChurchSchedulingDefaults).not.toHaveBeenCalled();
});

it("keeps church automation and automatic form creation as independent controls", async () => {
  const interaction = userEvent.setup();
  const confirm = jest.spyOn(window, "confirm").mockReturnValue(true);
  renderPanel();

  await interaction.click(await screen.findByRole("button", { name: "Enable form creation" }));

  await waitFor(() => expect(setAvailabilityAutomation).toHaveBeenCalledWith("church-1", expect.objectContaining({
    enabled: false,
    formCreationEnabled: true,
    revision: 1,
  })));
  expect(confirm).not.toHaveBeenCalled();
  confirm.mockRestore();
});

it("keeps a settings draft visible when the server rejects a stale save", async () => {
  const interaction = userEvent.setup();
  renderPanel();

  const preparationDay = await screen.findByRole("spinbutton", { name: "Prepare the schedule by day" });
  await interaction.clear(preparationDay);
  await interaction.type(preparationDay, "20");
  jest.mocked(saveChurchSchedulingDefaults).mockRejectedValueOnce(new Error("Settings changed in another session."));
  await interaction.click(await screen.findByRole("button", { name: "Save changes" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Settings changed in another session.");
  expect(screen.getByRole("spinbutton", { name: "Prepare the schedule by day" })).toHaveValue(20);
  expect(setAvailabilityAutomation).not.toHaveBeenCalled();
});

it("does not show an old save failure after the active team changes", async () => {
  const interaction = userEvent.setup();
  const view = renderPanel();
  let rejectSave: ((error: Error) => void) | undefined;
  jest.mocked(saveChurchSchedulingDefaults).mockImplementationOnce(() => new Promise((_, reject) => {
    rejectSave = reject;
  }));

  const preparationDay = await screen.findByRole("spinbutton", { name: "Prepare the schedule by day" });
  await interaction.clear(preparationDay);
  await interaction.type(preparationDay, "20");
  await interaction.click(await screen.findByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(rejectSave).toBeDefined());

  jest.mocked(getSchedulingAutomation).mockImplementation(async (_churchId, options) => response());
  view.rerender(<PanelHarness teamId="team-2" />);
  await waitFor(() => expect(getSchedulingAutomation).toHaveBeenCalledWith("church-1", {
    teamId: "team-2", periodId: "2026-12", includeActivity: false,
  }));
  rejectSave?.(new Error("The old team's settings changed."));

  await waitFor(() => expect(screen.getByRole("spinbutton", { name: "Prepare the schedule by day" })).toHaveValue(24));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("ignores a settings response after the selected team changes", async () => {
  let resolveOldLoad: ((value: SchedulingAutomationResponse) => void) | undefined;
  const staleResponse = response();
  staleResponse.defaults.settings = { ...settings, preparationDay: 17 };
  staleResponse.effective.settings = { ...settings, preparationDay: 17 };
  jest.mocked(getSchedulingAutomation)
    .mockImplementationOnce(() => new Promise((resolve) => { resolveOldLoad = resolve; }))
    .mockResolvedValueOnce(response());
  jest.mocked(previewSchedulingCycle).mockResolvedValue({
    success: true,
    preview: { cycle, actions, requestTiming: { eligible: true, status: "scheduled", reason: null } },
    savedCycle: null,
    isUnsavedPreview: true,
  });
  const view = render(<PanelHarness />);
  await waitFor(() => expect(resolveOldLoad).toBeDefined());

  view.rerender(<PanelHarness teamId="team-2" />);
  await waitFor(() => expect(getSchedulingAutomation).toHaveBeenCalledWith("church-1", {
    teamId: "team-2", periodId: "2026-12", includeActivity: false,
  }));
  await screen.findByRole("spinbutton", { name: "Prepare the schedule by day" });
  await act(async () => {
    resolveOldLoad?.(staleResponse);
    await Promise.resolve();
  });

  expect(screen.getByRole("spinbutton", { name: "Prepare the schedule by day" })).toHaveValue(24);
});

it("does not preview settings when the page unmounts during its initial load", async () => {
  let resolveLoad: ((value: SchedulingAutomationResponse) => void) | undefined;
  jest.mocked(getSchedulingAutomation).mockImplementationOnce(
    () => new Promise((resolve) => { resolveLoad = resolve; }),
  );
  const view = render(<PanelHarness />);
  await waitFor(() => expect(resolveLoad).toBeDefined());
  view.unmount();

  await act(async () => {
    resolveLoad?.(response());
    await Promise.resolve();
  });
  expect(previewSchedulingCycle).not.toHaveBeenCalled();
});

it("loads settings, saved cycle, and previews together on the dedicated page", async () => {
  renderPanel();

  await screen.findByRole("spinbutton", { name: "Prepare the schedule by day" });
  expect(getSchedulingAutomation).toHaveBeenCalledWith("church-1", {
    teamId: "team-1", periodId: "2026-12", includeActivity: false,
  });
  expect(getSchedulingCycle).not.toHaveBeenCalled();
  await waitFor(() => expect(previewSchedulingCycle).toHaveBeenCalled());
  expect(screen.queryByRole("button", { name: "Save cycle snapshot" })).not.toBeInTheDocument();
});

it("shows summary load failures as recoverable instead of reporting that no cycle exists", async () => {
  const interaction = userEvent.setup();
  jest.mocked(getSchedulingAutomation).mockRejectedValueOnce(new Error("Request failed"))
    .mockResolvedValueOnce(response());
  render(<PanelHarness presentation="summary" />);

  expect(await screen.findByRole("alert")).toHaveTextContent(/Could not load this cycle/);
  expect(screen.queryByText("No saved automation cycle for this period.")).not.toBeInTheDocument();
  await interaction.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("No saved automation cycle for this period.")).toBeInTheDocument();
  expect(getSchedulingAutomation).toHaveBeenCalledTimes(2);
});

it("uses church defaults immediately when a customized team returns to inheritance", async () => {
  const interaction = userEvent.setup();
  renderPanel({
    ...response(),
    override: {
      settingsId: "override-1", churchId: "church-1", teamId: "team-1",
      scopeType: "team_override", mode: "customize", settings: { ...settings, preparationDay: 19 }, revision: 2,
    },
    effective: {
      mode: "customize", enabled: true, settings: { ...settings, preparationDay: 19 },
      configurationRevision: "church:1:team:2", source: "team",
    },
  });

  const selectors = await screen.findAllByRole("combobox");
  await interaction.click(selectors[0]);
  await interaction.click(await screen.findByRole("option", { name: "This team" }));
  expect(await screen.findByRole("spinbutton", { name: "Prepare the schedule by day" })).toHaveValue(19);
  const updatedSelectors = await screen.findAllByRole("combobox");
  await interaction.click(updatedSelectors[1]);
  await interaction.click(await screen.findByRole("option", { name: "Use church default (prepare by day 24)" }));
  expect(screen.getByRole("spinbutton", { name: "Prepare the schedule by day" })).toHaveValue(24);
  await waitFor(() => expect(previewSchedulingCycle).toHaveBeenLastCalledWith("church-1", expect.objectContaining({
    draftOverride: { mode: "inherit", settings: null },
  })));
});

it("shows a saved cycle separately from the future-settings preview", async () => {
  renderPanel(response(cycle));

  expect(await screen.findByText("Current saved cycle")).toBeInTheDocument();
  expect(await screen.findByText("Settings preview")).toBeInTheDocument();
  expect(screen.getByText(/This cycle keeps its original settings and actions/)).toBeInTheDocument();
});

it("reports provider acceptance and failures separately in the saved timeline", async () => {
  renderPanel({ ...response(cycle), savedActions: [{
      ...actions[0],
      actionId: "action-email",
      id: "availability_email_delivery",
      actionType: "availability_email_delivery",
      state: "completed",
      result: { acceptedCount: 1, emailEligibleCount: 2, failedCount: 1, pendingCount: 0 },
    }] });


  expect(await screen.findByText("1 accepted by provider, 1 failed")).toBeInTheDocument();
  expect(screen.getByText("Needs attention")).toBeInTheDocument();
});

it("authorizes only the selected open notification for catch-up and refreshes its saved state", async () => {
  const interaction = userEvent.setup();
  const confirm = jest.spyOn(window, "confirm").mockReturnValue(true);
  const catchUpAction: SchedulingCycleAction = {
    ...actions[0],
    actionId: "action-follow-up",
    id: "availability_follow_up",
    actionType: "availability_follow_up",
    state: "review_required",
    requiresCatchUpAuthorization: true,
    lastError: "This action predates email activation and needs explicit administrator catch-up authorization.",
  };
  renderPanel({ ...response(cycle), savedActions: [catchUpAction] });
  jest.mocked(getSchedulingCycle).mockResolvedValueOnce({ success: true, savedCycle: cycle, savedActions: [{
    ...catchUpAction, state: "pending", enabled: true, requiresCatchUpAuthorization: false,
  }] });

  await interaction.click(await screen.findByRole("button", { name: "Authorize catch-up" }));

  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Remind nonresponders"));
  expect(authorizeSchedulingEmailCatchUp).toHaveBeenCalledWith("church-1", "team-1", "action-follow-up");
  await waitFor(() => expect(getSchedulingCycle).toHaveBeenCalledTimes(1));
  expect(await screen.findByText("Scheduled")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Authorize catch-up" })).not.toBeInTheDocument();
  confirm.mockRestore();
});

it("ignores a catch-up response after the selected team changes", async () => {
  const interaction = userEvent.setup();
  const confirm = jest.spyOn(window, "confirm").mockReturnValue(true);
  const catchUpAction: SchedulingCycleAction = {
    ...actions[0], actionId: "action-follow-up", id: "availability_follow_up",
    actionType: "availability_follow_up", state: "review_required", requiresCatchUpAuthorization: true,
    lastError: "This action predates email activation and needs explicit administrator catch-up authorization.",
  };
  const view = renderPanel({ ...response(cycle), savedActions: [catchUpAction] });
  jest.mocked(getSchedulingCycle).mockResolvedValueOnce({
    success: true, savedCycle: cycle, savedActions: [{
      ...catchUpAction, state: "pending", enabled: true, requiresCatchUpAuthorization: false,
    }],
  });
  let finishAuthorization: (() => void) | undefined;
  jest.mocked(authorizeSchedulingEmailCatchUp).mockImplementation(async () => {
    await new Promise<void>((resolve) => { finishAuthorization = resolve; });
    return { success: true, action: catchUpAction };
  });

  await interaction.click(await screen.findByRole("button", { name: "Authorize catch-up" }));
  await waitFor(() => expect(finishAuthorization).toBeDefined());
  const oldTeamReads = jest.mocked(getSchedulingCycle).mock.calls
    .filter(([, requestedTeamId]) => requestedTeamId === "team-1").length;

  jest.mocked(getSchedulingAutomation).mockImplementation(async (churchId, options) =>
    options?.teamId === "team-2" ? response() : { ...response(cycle), savedActions: [catchUpAction] });
  view.rerender(<PanelHarness teamId="team-2" />);
  await waitFor(() => expect(getSchedulingAutomation).toHaveBeenCalledWith("church-1", {
    teamId: "team-2", periodId: "2026-12", includeActivity: false,
  }));
  finishAuthorization?.();
  await waitFor(() => expect(jest.mocked(getSchedulingCycle).mock.calls
    .filter(([, requestedTeamId]) => requestedTeamId === "team-1")).toHaveLength(oldTeamReads));
  expect(screen.queryByRole("button", { name: "Authorize catch-up" })).not.toBeInTheDocument();
  confirm.mockRestore();
});
