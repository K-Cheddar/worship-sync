import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCHEDULING_AUTOMATION_SETTINGS, normalizeSchedulingAutomationSettings } from "./schedulingCycles.js";
import {
  addChurchCalendarDays,
  evaluateUpcomingServiceReminderSpacing,
  resolveUpcomingServiceReminderAuthorization,
  upcomingServiceReminderDeliveryDeadlineAt,
  upcomingServiceReminderDeliveryWindowOpen,
  upcomingServiceReminderDueAt,
} from "./schedulingUpcomingServiceReminderPolicy.js";

const enabledDefaults = (overrides = {}) => ({
  settings: { ...DEFAULT_SCHEDULING_AUTOMATION_SETTINGS, upcomingServiceReminderAfterDays: 7 },
  automaticUpcomingServiceRemindersEnabled: true,
  automaticUpcomingServiceRemindersActivatedAt: "2026-11-20T14:00:00.000Z",
  availabilityAutomationEnabled: true,
  availabilityAutomationActivatedAt: "2026-11-01T13:00:00.000Z",
  availabilityEmailDeliveryEnabled: true,
  availabilityEmailDeliveryActivatedAt: "2026-11-15T14:00:00.000Z",
  ...overrides,
});

test("new scheduling settings default upcoming reminder lead time to seven days", () => {
  assert.equal(DEFAULT_SCHEDULING_AUTOMATION_SETTINGS.upcomingServiceReminderAfterDays, 7);
  assert.equal(normalizeSchedulingAutomationSettings({}).upcomingServiceReminderAfterDays, 7);
  assert.equal(normalizeSchedulingAutomationSettings({ upcomingServiceReminderAfterDays: 14 }).upcomingServiceReminderAfterDays, 14);
  assert.throws(() => normalizeSchedulingAutomationSettings({ upcomingServiceReminderAfterDays: 15 }), /Upcoming service reminder timing/);
});

test("church calendar arithmetic retains the configured wall time through DST", () => {
  assert.equal(addChurchCalendarDays("2026-12-12", -7), "2026-12-05");
  assert.equal(upcomingServiceReminderDueAt({ serviceDate: "2026-12-12", leadDays: 7,
    localTime: "09:00", timeZone: "America/New_York" }), "2026-12-05T14:00:00.000Z");
  assert.equal(upcomingServiceReminderDueAt({ serviceDate: "2026-03-15", leadDays: 7,
    localTime: "09:00", timeZone: "America/New_York" }), "2026-03-08T13:00:00.000Z");
  // 02:30 does not exist on the spring transition date, so no automatic action is queued.
  assert.equal(upcomingServiceReminderDueAt({ serviceDate: "2026-03-15", leadDays: 7,
    localTime: "02:30", timeZone: "America/New_York" }), null);
  // During a fall fold, the shared wall-time resolver chooses the earlier instant.
  assert.equal(upcomingServiceReminderDueAt({ serviceDate: "2026-11-08", leadDays: 7,
    localTime: "01:30", timeZone: "America/New_York" }), "2026-11-01T05:30:00.000Z");
});

test("reminder authorization requires each explicit church gate and honors team timing and opt-out", () => {
  const dueAt = "2026-12-05T14:00:00.000Z";
  const defaults = enabledDefaults();
  assert.equal(resolveUpcomingServiceReminderAuthorization({ defaults: { ...defaults,
    automaticUpcomingServiceRemindersEnabled: false }, override: null, dueAt }).eligible, false);
  assert.equal(resolveUpcomingServiceReminderAuthorization({ defaults: { ...defaults,
    availabilityAutomationEnabled: false }, override: null, dueAt }).eligible, false);
  assert.equal(resolveUpcomingServiceReminderAuthorization({ defaults: { ...defaults,
    availabilityEmailDeliveryEnabled: false }, override: null, dueAt }).eligible, false);
  const customized = resolveUpcomingServiceReminderAuthorization({ defaults,
    override: { automaticUpcomingServiceRemindersMode: "customize", automaticUpcomingServiceReminderAfterDays: 3,
      automaticUpcomingServiceRemindersActivatedAt: "2026-11-25T14:00:00.000Z" }, dueAt });
  assert.equal(customized.eligible, true);
  assert.equal(customized.leadDays, 3);
  assert.equal(customized.activationBoundaryAt, "2026-11-25T14:00:00.000Z");
  assert.equal(resolveUpcomingServiceReminderAuthorization({ defaults,
    override: { automaticUpcomingServiceRemindersMode: "disabled" }, dueAt }).eligible, false);
});

test("SMS-only reminder authorization is independent of email activation", () => {
  const defaults = enabledDefaults({ availabilityEmailDeliveryEnabled: false,
    upcomingServiceReminderNotificationChannel: "sms", automaticSmsDeliveryEnabled: true,
    automaticSmsDeliveryAuthorizedBy: "church-admin",
    automaticSmsDeliveryActivatedAt: "2026-11-18T14:00:00.000Z",
    upcomingServiceReminderNotificationChannelRevision: 3 });
  const authorization = resolveUpcomingServiceReminderAuthorization({ defaults, override: null,
    dueAt: "2026-12-05T14:00:00.000Z" });
  assert.equal(authorization.eligible, true);
  assert.deepEqual(authorization.selectedChannels, { email: false, sms: true });
  assert.equal(authorization.emailBoundary, "");
  assert.equal(authorization.smsBoundary, "2026-11-18T14:00:00.000Z");
});

test("activation boundaries hold historical reminder due times", () => {
  const defaults = enabledDefaults({ automaticUpcomingServiceRemindersActivatedAt: "2026-12-06T14:00:00.000Z" });
  const result = resolveUpcomingServiceReminderAuthorization({ defaults, override: null, dueAt: "2026-12-05T14:00:00.000Z" });
  assert.equal(result.eligible, false);
  assert.match(result.reason, /predates/);
});

test("related automatic email spacing waits 24 hours or suppresses within a day of service", () => {
  const now = "2026-12-04T15:00:00.000Z";
  assert.deepEqual(evaluateUpcomingServiceReminderSpacing({ acceptedAt: "2026-12-04T10:00:00.000Z", now,
    serviceStartAt: "2026-12-12T15:00:00.000Z" }), {
    eligible: false, retryAt: "2026-12-05T10:00:00.000Z", suppressed: false,
  });
  assert.deepEqual(evaluateUpcomingServiceReminderSpacing({ acceptedAt: "2026-12-04T10:00:00.000Z", now,
    serviceStartAt: "2026-12-05T10:00:00.000Z" }), { eligible: false, retryAt: null, suppressed: true });
  assert.equal(evaluateUpcomingServiceReminderSpacing({ acceptedAt: "2026-12-03T10:00:00.000Z", now,
    serviceStartAt: "2026-12-12T15:00:00.000Z" }).eligible, true);
});

test("reminder recovery deadline is the earlier of due plus 72 hours and service start", () => {
  const dueAt = "2026-12-05T14:00:00.000Z";
  assert.equal(upcomingServiceReminderDeliveryDeadlineAt({ dueAt, serviceStartAt: "2026-12-12T14:00:00.000Z" }),
    "2026-12-08T14:00:00.000Z");
  assert.equal(upcomingServiceReminderDeliveryDeadlineAt({ dueAt, serviceStartAt: "2026-12-06T14:00:00.000Z" }),
    "2026-12-06T14:00:00.000Z");
  assert.equal(upcomingServiceReminderDeliveryWindowOpen({ dueAt, serviceStartAt: "2026-12-12T14:00:00.000Z",
    now: "2026-12-08T13:59:59.999Z" }), true);
  assert.equal(upcomingServiceReminderDeliveryWindowOpen({ dueAt, serviceStartAt: "2026-12-12T14:00:00.000Z",
    now: "2026-12-08T14:00:00.000Z" }), false);
  assert.equal(upcomingServiceReminderDeliveryWindowOpen({ dueAt, serviceStartAt: "2026-12-06T14:00:00.000Z",
    now: "2026-12-06T14:00:00.000Z" }), false);
});
