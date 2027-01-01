import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build, preview } from "vite";
import react from "@vitejs/plugin-react";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "../../node_modules/playwright");
const root = process.cwd();
const buildDirectory = await mkdtemp(join(tmpdir(), "worshipsync-scheduling-settings-"));
const screenshots = resolve(root, "../artifacts/scheduling-settings-review");
await mkdir(screenshots, { recursive: true });

const apiCode = `
const fixture = () => window.__schedulingSettingsReview;
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const currentChannels = (data) => ({
  availabilityRequest: data.override.availabilityRequestNotificationChannelMode === "override"
    ? data.override.availabilityRequestNotificationChannel : data.defaults.availabilityRequestNotificationChannel,
  availabilityFollowUp: data.override.availabilityFollowUpNotificationChannelMode === "override"
    ? data.override.availabilityFollowUpNotificationChannel : data.defaults.availabilityFollowUpNotificationChannel,
});
const cycleFor = (teamId, periodId, config = fixture().defaults.settings, cycleId = "review-cycle-saved") => ({
  ...fixture().savedCycle, cycleId, teamId, periodId,
  effectiveConfiguration: { ...config },
});
const actionsFor = (cycleId, teamId, periodId, mode = "preview") => {
  const common = { cycleId, churchId: "review-church", teamId, periodId,
    localTime: "09:00", serviceTimeZone: "America/New_York", enabled: true,
    relatedFormId: null, relatedScheduleId: null, configurationRevision: "church:4",
    cancelReason: null, supersededByActionId: null, attemptCount: 0, claimedAt: null,
    claimExpiresAt: null, lastAttemptAt: null, completedAt: null, lastError: null,
    result: null, schemaVersion: 1, createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z" };
  return [
    ["availability_request", "December 10, 2026", "2026-12-10"],
    ["availability_follow_up", "December 13, 2026", "2026-12-13"],
    ["availability_response_deadline", "December 17, 2026", "2026-12-17"],
    ["prepare_schedule_draft", "December 20, 2026", "2026-12-20"],
    ["manual_review_and_publish", "", null],
  ].map(([actionType, _label, localDate], index) => ({
    ...common, actionId: mode + "-" + index, id: mode + "-" + index, actionType, localDate,
    dueAt: localDate ? localDate + "T14:00:00.000Z" : null,
    state: actionType === "manual_review_and_publish" ? "manual" : "planned",
    requiresPreparationAuthorization: false, requiresCatchUpAuthorization: false,
  }));
};
export const getSchedulingAutomation = async (churchId, options = {}) => {
  const data = fixture();
  const teamId = options.teamId || "";
  const defaults = structuredClone(data.defaults);
  const override = teamId ? { ...structuredClone(data.override), teamId } : null;
  const effectiveSettings = override?.mode === "customize" ? override.settings : defaults.settings;
  const cycle = teamId ? { ...structuredClone(data.savedCycle), teamId, periodId: options.periodId } : null;
  const actions = teamId ? data.savedActions.map((action) => ({ ...action, teamId, periodId: options.periodId })) : [];
  return {
    success: true, churchId, team: teamId ? { teamId, name: data.teams.find((team) => team.teamId === teamId)?.name || "Team" } : null,
    serviceTimeZone: "America/New_York", defaults, override,
    effective: { mode: override?.mode || "inherit", enabled: override?.mode !== "disabled", settings: effectiveSettings,
      configurationRevision: "church:" + defaults.revision, source: override?.mode === "customize" ? "team" : "church" },
    availabilityNotificationChannels: currentChannels({ defaults, override: override || data.override }),
    assignmentNotificationChannels: {
      assignmentConfirmationFollowUp: override?.assignmentConfirmationFollowUpNotificationChannelMode === "override"
        ? override.assignmentConfirmationFollowUpNotificationChannel : defaults.assignmentConfirmationFollowUpNotificationChannel,
      upcomingServiceReminder: override?.upcomingServiceReminderNotificationChannelMode === "override"
        ? override.upcomingServiceReminderNotificationChannel : defaults.upcomingServiceReminderNotificationChannel,
    },
    smsMessagingReady: data.smsMessagingReady,
    smsMessagingReadinessMessage: data.smsMessagingReadinessMessage,
    smsServerGateEnabled: data.smsServerGateEnabled,
    smsServerGateReadinessMessage: data.smsServerGateReadinessMessage,
    savedCycle: cycle, savedActions: actions,
  };
};
export const previewSchedulingCycle = async (_churchId, body) => {
  const cycle = cycleFor(body.teamId, body.periodId,
    body.draftDefaults || fixture().defaults.settings, "review-cycle-preview");
  const actions = actionsFor(cycle.cycleId, body.teamId, body.periodId);
  return { success: true, preview: { cycle, actions, requestTiming: { eligible: true, status: "scheduled", reason: null } },
    savedCycle: null, isUnsavedPreview: true };
};
export const saveChurchSchedulingDefaults = async (_churchId, body) => {
  if (fixture().saveMode === "pending") return new Promise(() => {});
  if (fixture().saveMode === "fail") throw new Error("Could not save the review settings. Your changes are still here.");
  Object.assign(fixture().defaults, body, { revision: fixture().defaults.revision + 1 });
  return { success: true, defaults: structuredClone(fixture().defaults) };
};
export const saveTeamSchedulingOverride = async (_churchId, _teamId, body) => {
  Object.assign(fixture().override, body, { revision: fixture().override.revision + 1 });
  return { success: true, override: structuredClone(fixture().override) };
};
export const getSchedulingCycle = async (_churchId, teamId, periodId) => ({
  success: true, savedCycle: cycleFor(teamId, periodId), savedActions: fixture().savedActions,
});
const saveDefaults = async (changes) => {
  Object.assign(fixture().defaults, changes, { revision: fixture().defaults.revision + 1 });
  return { success: true, defaults: structuredClone(fixture().defaults) };
};
export const setAvailabilityAutomation = async (_churchId, body) => saveDefaults({
  availabilityAutomationEnabled: body.enabled, availabilityFormCreationEnabled: body.formCreationEnabled,
});
export const setAvailabilityEmailDelivery = async (_churchId, body) => saveDefaults({ availabilityEmailDeliveryEnabled: body.enabled });
export const setAutomaticDraftPreparation = async (_churchId, body) => saveDefaults({ automaticDraftPreparationEnabled: body.enabled });
export const setAutomaticPublishedScheduleNotifications = async (_churchId, body) => saveDefaults({
  automaticPublishedScheduleNotificationsEnabled: body.channel !== "off", publishedScheduleNotificationChannel: body.channel,
});
export const setAssignmentConfirmationFollowUps = async (_churchId, body) => saveDefaults({ automaticAssignmentConfirmationFollowUpsEnabled: body.enabled });
export const setUpcomingServiceReminders = async (_churchId, body) => saveDefaults({ automaticUpcomingServiceRemindersEnabled: body.enabled });
export const setAutomaticSmsDeliveryAuthorization = async (_churchId, body) => saveDefaults({ automaticSmsDeliveryEnabled: body.enabled });
export const authorizeSchedulingDraftPreparation = async () => ({ success: true, action: fixture().savedActions[0] });
export const authorizeSchedulingEmailCatchUp = async () => ({ success: true, action: fixture().savedActions[0] });
`;

const teamContextCode = `
export const useTeamsPage = () => {
  const fixture = window.__schedulingSettingsReview;
  const isLeader = new URLSearchParams(window.location.search).get("viewer") === "leader";
  return {
    churchId: "review-church",
    pageData: { teams: fixture.teams },
    canEditTeams: !isLeader,
    canEditTeam: (teamId) => fixture.teams.some((team) => team.teamId === teamId),
    serviceTimeZone: "America/New_York",
  };
};
`;

const virtualModules = new Map([
  ["\0scheduling-settings-api", apiCode],
  ["\0scheduling-settings-team-context", teamContextCode],
]);
const plugin = {
  name: "scheduling-settings-review-fixture",
  enforce: "pre",
  resolveId(source, importer) {
    const normalizedImporter = importer?.replaceAll("\\", "/") || "";
    if (normalizedImporter.endsWith("/components/SchedulingAutomationPanel.tsx") && source.endsWith("api/auth")) {
      return "\0scheduling-settings-api";
    }
    if (normalizedImporter.endsWith("/pages/SchedulingSettingsPage.tsx") && source === "../TeamsPageContext") {
      return "\0scheduling-settings-team-context";
    }
    return null;
  },
  load(id) {
    return virtualModules.get(id) ?? null;
  },
};

let server;
let browser;
try {
  await build({
    configFile: false,
    root,
    logLevel: "error",
    plugins: [plugin, react()],
    resolve: { alias: { "@": resolve(root, "src") } },
    build: {
      outDir: join(buildDirectory, "dist"),
      rollupOptions: { input: resolve(root, "e2e/scheduling-settings-review-fixture.html") },
    },
  });
  server = await preview({
    configFile: false,
    root,
    build: { outDir: join(buildDirectory, "dist") },
    preview: { host: "127.0.0.1", port: 3139, strictPort: true },
  });
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const url = (search = "") => `http://127.0.0.1:3139/e2e/scheduling-settings-review-fixture.html${search}#/teams-and-services/scheduling?teamId=team-main&period=2027-01`;

  for (const width of [360, 390, 768, 1024, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(url());
    await page.getByRole("heading", { name: "Scheduling automation", level: 1 }).waitFor();
    await page.getByRole("heading", { name: "Current saved cycle" }).waitFor();
    await page.getByRole("heading", { name: "Cycle timing preview" }).waitFor();
    assert.equal(await page.getByRole("heading", { name: "Scheduling automation", level: 2 }).count(), 1);
    assert.equal(await page.getByRole("heading", { name: "Notifications", level: 2 }).count(), 1);
    assert.equal(await page.getByRole("heading", { name: /Scheduling timeline/ }).count(), 1);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${width}px settings page overflows horizontally`);
    assert.ok(await page.getByText(/Saved execution time: 08:00/).count(), "saved cycle should use its own execution time");
    await page.screenshot({ path: join(screenshots, `church-defaults-${width}.png`), fullPage: true });
    for (const [sectionName, slug] of [
      ["Scheduling automation", "automation"],
      ["Notifications", "notifications"],
      [/Scheduling timeline/, "timeline"],
    ]) {
      await page.getByRole("heading", { name: sectionName, level: 2 }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(screenshots, `church-defaults-${width}-${slug}.png`) });
    }
    console.log(`Church defaults: ${width}px, three sections, saved timeline and preview, no horizontal overflow`);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url("?viewer=leader"));
  await page.getByRole("combobox", { name: "Team:" }).waitFor();
  await page.getByText(/inherited church default/).first().waitFor();
  const notificationsHeading = page.getByRole("heading", { name: "Notifications", level: 2 });
  const beforeNavigation = await notificationsHeading.boundingBox();
  await page.getByRole("link", { name: "Notifications", exact: true }).click();
  await page.waitForFunction(() => window.location.hash.includes("#notification-settings"));
  if (beforeNavigation) {
    await page.waitForFunction((previousY) => {
      const heading = document.getElementById("notification-settings-heading");
      return Boolean(heading && heading.getBoundingClientRect().y < previousY - 40);
    }, beforeNavigation.y);
  }
  const afterNavigation = await notificationsHeading.boundingBox();
  assert.ok(beforeNavigation && afterNavigation && afterNavigation.y < beforeNavigation.y,
    "section navigation should scroll to Notifications while preserving the HashRouter route");
  assert.ok(page.url().includes("/teams-and-services/scheduling?teamId=team-main&period=2027-01"),
    "section navigation should retain team and period query settings");
  await page.getByRole("link", { name: "Scheduling timeline", exact: true }).click();
  await page.waitForFunction(() => window.location.hash.includes("#scheduling-timeline"));
  await page.waitForFunction(() => {
    const heading = document.getElementById("scheduling-timeline-heading");
    return Boolean(heading && heading.getBoundingClientRect().y < 150);
  });
  const timelineY = (await page.getByRole("heading", { name: /Scheduling timeline/, level: 2 }).boundingBox())?.y;
  assert.ok(typeof timelineY === "number" && timelineY < 150, "timeline navigation should scroll the loaded section into view");
  await page.screenshot({ path: join(screenshots, "multi-team-leader-inherited-390.png"), fullPage: true });

  await page.goto(url("?viewer=leader&teams=single"));
  await page.getByText(/Team settings/).waitFor();
  assert.equal(await page.getByRole("combobox", { name: "Team:" }).count(), 0, "single-team leader should not see a team selector");
  await page.screenshot({ path: join(screenshots, "single-team-leader-390.png"), fullPage: true });

  await page.goto("http://127.0.0.1:3139/e2e/scheduling-settings-review-fixture.html?teams=none#/teams-and-services/scheduling?period=2027-01");
  await page.getByText("Teams and Services · Church defaults").waitFor();
  await page.getByText(/Church defaults · no teams have been created yet/).waitFor();
  await page.getByText(/Cycle timing previews need a team, but these settings are still available without one/).waitFor();
  await page.getByText(/Select a team to calculate its cycle timing preview/).waitFor();
  await page.screenshot({ path: join(screenshots, "church-defaults-no-teams-overview-390.png") });
  await page.screenshot({ path: join(screenshots, "church-defaults-no-teams-390.png"), fullPage: true });

  await page.goto(url("?scenario=disabled"));
  await page.getByText(/Disabled church-wide/).waitFor();
  await page.getByText(/preference stays saved and will apply if this purpose is enabled again/).waitFor();
  await page.screenshot({ path: join(screenshots, "disabled-purpose-390.png"), fullPage: true });

  await page.goto(url());
  const preparationDay = page.getByRole("spinbutton", { name: "Prepare the schedule by day" });
  await preparationDay.fill("21");
  await page.getByText("Unsaved changes").waitFor();
  const saveButton = page.getByRole("button", { name: "Save changes" });
  await saveButton.scrollIntoViewIfNeeded();
  const stickyBar = page.locator("div.sticky").filter({ has: saveButton });
  const actionBox = await stickyBar.boundingBox();
  const navBox = await page.getByTestId("mobile-workspace-navigation").boundingBox();
  assert.ok(actionBox && navBox && actionBox.y + actionBox.height <= navBox.y + 1,
    "mobile sticky actions should remain above the workspace navigation");
  await page.screenshot({ path: join(screenshots, "unsaved-changes-mobile-390.png") });

  await page.getByRole("button", { name: "Discard changes" }).click();
  const discardDialog = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  await discardDialog.waitFor();
  await page.screenshot({ path: join(screenshots, "discard-confirmation-390.png") });
  await page.getByRole("button", { name: "Cancel" }).click();

  await page.goto(url("?save=pending"));
  await page.getByRole("spinbutton", { name: "Prepare the schedule by day" }).fill("21");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByText(/Saving changes/).waitFor();
  assert.equal(await page.getByRole("spinbutton", { name: "Prepare the schedule by day" }).isDisabled(), true);
  assert.equal(await page.getByRole("combobox", { name: "Team:" }).isDisabled(), true,
    "team scope selection should lock synchronously during save");
  assert.equal(await page.getByLabel("Schedule period").isDisabled(), true,
    "period selection should lock synchronously during save");
  await page.getByRole("button", { name: "Save changes" }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(screenshots, "saving-mobile-390.png") });

  await page.goto(url("?save=fail"));
  await page.getByRole("spinbutton", { name: "Prepare the schedule by day" }).fill("21");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByRole("alert").filter({ hasText: "Your changes are still here" }).waitFor();
  assert.equal(await page.getByRole("spinbutton", { name: "Prepare the schedule by day" }).inputValue(), "21");
  await page.getByRole("button", { name: "Save changes" }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(screenshots, "save-failure-mobile-390.png") });

  await page.goto(url());
  await page.getByRole("button", { name: "Authorize automatic texting" }).scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: "Authorize automatic texting" }).click();
  await page.getByRole("dialog", { name: "Authorize automatic texting?" }).waitFor();
  await page.screenshot({ path: join(screenshots, "authorization-confirmation-390.png") });

  assert.deepEqual(errors, [], "settings visual review should have no browser exceptions");
  console.log(`Screenshots saved under ${screenshots}`);
} finally {
  await browser?.close();
  await server?.httpServer.close();
  await rm(buildDirectory, { recursive: true, force: true });
}
