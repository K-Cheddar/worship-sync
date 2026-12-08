import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { build, preview } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "../../node_modules/playwright");
const root = process.cwd();
const buildDirectory = await mkdtemp(join(tmpdir(), "worshipsync-schedule-change-review-"));
const screenshotDirectory = resolve(root, "../artifacts/schedule-change-review");
const input = resolve(root, "e2e/schedule-change-review-fixture.html");
await mkdir(screenshotDirectory, { recursive: true });

const makeSummary = (scheduleId, changeCount, affectedVolunteerCount) => ({
  scheduleId,
  churchId: "church-a",
  teamId: "team-a",
  baselineSource: "publication",
  baselineRevision: "2026-12-01T12:00:00.000Z",
  scheduleRevision: "2026-12-04T12:00:00.000Z",
  changeCount,
  affectedVolunteerCount,
  categoryCounts: { newAssignments: 1, removedAssignments: 1, reassignedSlots: 1,
    positionChanges: 1, positionNameChanges: 0, serviceChanges: 1 },
});
const current = (overrides = {}) => ({
  occurrenceId: "service-a@2026-12-13",
  logicalOccurrenceId: "service-a@2026-12-13",
  serviceName: "Sunday Gathering",
  serviceDate: "2026-12-13",
  startsAt: "2026-12-13T15:00:00.000Z",
  cellKey: "camera::0",
  positionId: "camera",
  positionName: "Camera 1",
  memberId: "member-james",
  assignmentGeneration: "generation-current",
  communicationEvidence: [{ state: "no_matching_initial_delivery_found", channel: "" }],
  ...overrides,
});
const mixedDetails = [
  { changeId: "change-added", category: "assignment_added", occurrenceIdentity: "service-a@2026-12-13",
    affectedMemberIds: ["member-james"], affectedPeople: [{ memberId: "member-james", name: "James Williams" }],
    after: current({ communicationEvidence: [{ state: "queued", channel: "email" }] }) },
  { changeId: "change-removed", category: "assignment_removed", occurrenceIdentity: "service-a@2026-12-13",
    affectedMemberIds: ["member-alex"], affectedPeople: [{ memberId: "member-alex", name: "Alex Johnson" }],
    before: current({ memberId: "member-alex", assignmentGeneration: "generation-old", communicationEvidence: [
      { state: "provider_accepted", channel: "sms", acceptedAt: "2026-12-02T12:00:00.000Z", deliveryConfirmed: true },
    ] }) },
  { changeId: "change-reassigned", category: "assignment_reassigned", occurrenceIdentity: "service-a@2026-12-13",
    affectedMemberIds: ["member-alex", "member-sam"], affectedPeople: [
      { memberId: "member-alex", name: "Alex Johnson" }, { memberId: "member-sam", name: "Sam Parker" },
    ], before: current({ memberId: "member-alex", assignmentGeneration: "generation-old" }),
    after: current({ memberId: "member-sam", assignmentGeneration: "generation-new" }) },
  { changeId: "change-position", category: "position_changed", occurrenceIdentity: "service-a@2026-12-13",
    affectedMemberIds: ["member-jordan"], affectedPeople: [{ memberId: "member-jordan", name: "Jordan Lee" }],
    before: current({ memberId: "member-jordan", positionName: "Audio" }),
    after: current({ memberId: "member-jordan", positionId: "presentation", cellKey: "presentation::0", positionName: "Presentation" }) },
  { changeId: "change-service", category: "service_details_changed", occurrenceIdentity: "service-a@2026-12-13",
    affectedMemberIds: ["member-casey"], affectedPeople: [{ memberId: "member-casey", name: "Casey Morgan" }],
    beforeOccurrence: { occurrenceId: "service-a@2026-12-13", logicalOccurrenceId: "service-a@2026-12-13", serviceId: "service-a",
      serviceIds: ["service-a"], name: "Sunday Gathering", startsAt: "2026-12-13T15:00:00.000Z", serviceDate: "2026-12-13" },
    afterOccurrence: { occurrenceId: "service-a@2026-12-13", logicalOccurrenceId: "service-a@2026-12-13", serviceId: "service-a",
      serviceIds: ["service-a"], name: "Sunday Gathering", startsAt: "2026-12-13T15:30:00.000Z", serviceDate: "2026-12-13" },
    fieldsChanged: ["startsAt"], communicationDetailsAvailable: false,
    beforeAssignments: [current({ memberId: "member-casey", communicationEvidence: [{ state: "uncertain", channel: "email" }] })],
    afterAssignments: [current({ memberId: "member-casey", startsAt: "2026-12-13T15:30:00.000Z",
      communicationEvidence: [{ state: "failed", channel: "email" }] })] },
];
const largeDetails = (scheduleId) => Array.from({ length: 80 }, (_, index) => ({
  changeId: `large-${index}`,
  category: "assignment_added",
  occurrenceIdentity: `${scheduleId}:service-a@2026-12-${String((index % 28) + 1).padStart(2, "0")}`,
  affectedMemberIds: [`member-${index}`],
  affectedPeople: [{ memberId: `member-${index}`, name: `Volunteer ${index + 1}` }],
  after: current({ memberId: `member-${index}`, occurrenceId: `service-a@2026-12-${String((index % 28) + 1).padStart(2, "0")}` }),
}));

const viteOptions = {
  configFile: false,
  root,
  logLevel: "error",
  plugins: [react()],
  resolve: { alias: { "@": resolve(root, "src") } },
  build: {
    outDir: join(buildDirectory, "dist"),
    rollupOptions: { input },
  },
};
let server;
let browser;
try {
  await build(viteOptions);
  server = await preview({ ...viteOptions, preview: { host: "127.0.0.1", port: 3121, strictPort: true } });
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const errors = [];
  const requests = [];
  const summaryAttempts = new Map();
  let releaseLoading;
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/churches/church-a/team-schedules/**/changes**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    requests.push({ method: request.method(), path: url.pathname });
    if (request.method() !== "GET") {
      await route.fulfill({ status: 405, json: { message: "Only read requests are allowed in this fixture." } });
      return;
    }
    const match = url.pathname.match(/team-schedules\/([^/]+)\/changes(\/details)?$/);
    const scheduleId = decodeURIComponent(match?.[1] || "");
    const detailsRequest = Boolean(match?.[2]);
    if (scheduleId === "schedule-loading" && !detailsRequest) {
      await new Promise((resolve) => { releaseLoading = resolve; });
    }
    if (scheduleId === "schedule-error" && !detailsRequest) {
      const attempt = (summaryAttempts.get(scheduleId) || 0) + 1;
      summaryAttempts.set(scheduleId, attempt);
      if (attempt === 1) {
        await route.fulfill({ status: 503, json: { message: "Temporary offline response" } });
        return;
      }
    }
    const changeCount = scheduleId === "schedule-none" ? 0 : scheduleId === "schedule-large" ? 80 : 5;
    const summary = makeSummary(scheduleId, changeCount, scheduleId === "schedule-large" ? 80 : 4);
    await route.fulfill({ status: 200, json: detailsRequest ? {
      success: true,
      scheduleId,
      scheduleRevision: "2026-12-04T12:00:00.000Z",
      state: "ready",
      summary,
      details: scheduleId === "schedule-large" ? largeDetails(scheduleId) : mixedDetails,
      communicationEvidenceComplete: true,
    } : {
      success: true,
      scheduleId,
      scheduleRevision: "2026-12-04T12:00:00.000Z",
      state: "ready",
      summary,
    } });
  });

  await page.goto("http://127.0.0.1:3121/e2e/schedule-change-review-fixture.html");
  const review = page.getByRole("button", { name: "Review changes" });
  await review.waitFor();
  assert.match(await page.locator("[aria-labelledby='schedule-change-summary-heading']").innerText(), /5 meaningful differences/);
  await review.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Schedule changes" });
  await dialog.waitFor();
  await dialog.getByRole("heading", { name: /James Williams/ }).waitFor();
  assert.match(await dialog.innerText(), /This view is read-only/);
  assert.match(await dialog.innerText(), /Earlier message text is not stored here/);
  assert.match(await dialog.innerText(), /James Williams \u00b7 Assignment added/);
  assert.match(await dialog.innerText(), /Delivery confirmed by text/);
  assert.match(await dialog.innerText(), /Delivery outcome needs review/);
  assert.match(await dialog.innerText(), /Delivery failed/);
  assert.match(await dialog.innerText(), /No matching initial message record found/);
  assert.equal(await dialog.getByRole("button", { name: /send|authorize|dismiss|mark reviewed/i }).count(), 0,
    "the review exposes no delivery authorization or dismissal control");

  const widths = [360, 390, 768, 1024, 1280, 1920];
  const layouts = [];
  for (const width of widths) {
    await page.setViewportSize({ width, height: width <= 390 ? 780 : 900 });
    await page.waitForTimeout(160);
    const measurement = await page.evaluate(() => {
      const dialogElement = document.querySelector("[role='dialog']");
      const content = dialogElement?.querySelector("[data-testid='modal-content']");
      const rect = dialogElement?.getBoundingClientRect();
      return {
        width: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        dialog: { x: rect?.x ?? -1, right: rect?.right ?? -1, width: rect?.width ?? -1 },
        content: { clientWidth: content?.clientWidth ?? -1, scrollWidth: content?.scrollWidth ?? -1,
          clientHeight: content?.clientHeight ?? -1, scrollHeight: content?.scrollHeight ?? -1 },
      };
    });
    assert.ok(measurement.dialog.x >= 0 && measurement.dialog.right <= width, `dialog fits at ${width}px`);
    assert.ok(measurement.documentWidth <= width, `page does not overflow at ${width}px`);
    assert.ok(measurement.content.scrollWidth <= measurement.content.clientWidth + 1, `details do not overflow at ${width}px`);
    layouts.push(measurement);
    await page.screenshot({ path: resolve(screenshotDirectory, `schedule-change-review-${width}.png`) });
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.equal(await review.evaluate((button) => button === document.activeElement), true, "Escape restores focus to Review changes");

  await page.getByRole("button", { name: "No changes" }).click();
  await page.getByRole("heading", { name: "Schedule changes to review" }).waitFor({ state: "detached" });
  await page.getByText("Schedule assignments remain available here while changes are reviewed.").waitFor();
  assert.equal(await page.getByRole("heading", { name: "Schedule changes to review" }).count(), 0,
    "a zero-difference schedule has no banner");

  await page.getByRole("button", { name: "Failed summary" }).click();
  await page.getByText("Schedule changes could not be checked.").waitFor();
  assert.equal(await page.getByRole("heading", { name: "Schedule changes to review" }).count(), 0,
    "a failed summary never becomes a false zero or stale count");
  await page.getByRole("button", { name: "Retry" }).click();
  await page.getByRole("heading", { name: "Schedule changes to review" }).waitFor();

  await page.getByRole("button", { name: "Loading summary" }).click();
  await page.getByText(/Checking saved schedule changes/).waitFor();
  assert.equal(typeof releaseLoading, "function");
  releaseLoading();
  await page.getByRole("button", { name: "Review changes" }).waitFor();

  await page.getByRole("button", { name: "Large schedule" }).click();
  await page.getByText(/80 meaningful differences/).waitFor();
  await page.getByRole("button", { name: "Review changes" }).click();
  const largeDialog = page.getByRole("dialog", { name: "Schedule changes" });
  await largeDialog.waitFor();
  const largeScroll = await largeDialog.locator("[data-testid='modal-content']").evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  assert.ok(largeScroll.scrollHeight > largeScroll.clientHeight, "large details remain in the bounded scroll region");
  assert.ok(largeScroll.scrollWidth <= largeScroll.clientWidth + 1, "large details do not overflow horizontally");
  await page.keyboard.press("Escape");

  const requestsBeforeLimited = requests.length;
  await page.getByRole("button", { name: "Switch to limited access" }).click();
  await page.getByText("You have read-only access to this schedule.").waitFor();
  assert.equal(requests.length, requestsBeforeLimited, "read-only schedule access does not load editor change data");
  await page.getByRole("button", { name: "Switch to editor access" }).click();
  await page.getByRole("button", { name: "Review changes" }).waitFor();

  assert.ok(requests.length > 0);
  assert.ok(requests.every((request) => request.method === "GET" && request.path.includes("/changes")),
    "summary and details review issue no mutation or message dispatch requests");
  assert.deepEqual(errors, []);
  console.log("PASS schedule change review at 360, 390, 768, 1024, 1280, and 1920px; states, evidence, large details, keyboard focus, limited access, and read-only requests verified");
  console.log(JSON.stringify({ screenshots: screenshotDirectory, layouts, requestCount: requests.length }, null, 2));
} finally {
  await browser?.close();
  await server?.close();
  await rm(buildDirectory, { recursive: true, force: true });
}
