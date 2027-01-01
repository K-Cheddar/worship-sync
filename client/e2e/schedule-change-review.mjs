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
const reviewAssignments = (memberId, overrides = {}) => [{
  occurrenceId: "service-a@2026-12-13",
  logicalOccurrenceId: "service-a@2026-12-13",
  serviceName: "Sunday Gathering",
  serviceDate: "2026-12-13",
  startsAt: "2026-12-13T15:00:00.000Z",
  cellKey: "camera::0",
  positionId: "camera",
  positionName: "Camera 1",
  memberId,
  assignmentGeneration: `generation-${memberId}`,
  ...overrides,
}];
const proposal = (memberId, name, overrides = {}) => ({
  memberId,
  name,
  items: [{
    differenceId: `difference-${memberId}`,
    contentFingerprint: `content-${memberId}`,
    kind: memberId === "member-james" ? "initial_assignment" : "assignment_update",
    purpose: memberId === "member-james" ? "schedule_initial_notification" : "schedule_change_assignment_update",
    previousAssignments: [],
    currentAssignments: reviewAssignments(memberId),
    previousContentKnown: false,
    evidenceState: "no_matching_evidence",
    changeIds: ["change-added"],
    changeFingerprints: ["fingerprint-added"],
  }],
  changeIds: ["change-added"],
  changeFingerprints: ["fingerprint-added"],
  addressedChannels: [],
  evidenceState: "no_matching_evidence",
  channels: {
    email: { eligible: true, reason: "Ready for review", destinationFingerprint: "destination-email", eligibilityFingerprint: "eligibility-email" },
    sms: { eligible: true, reason: "Ready for review", destinationFingerprint: "destination-sms", eligibilityFingerprint: "eligibility-sms" },
  },
  ...overrides,
});
const reviewPayload = (scheduleId, stale = false, updated = false) => ({
  success: true,
  scheduleId,
  scheduleRevision: "2026-12-04T12:00:00.000Z",
  state: "ready",
  summary: makeSummary(scheduleId, 5, 4),
  details: mixedDetails,
  proposals: [
    proposal("member-james", "James Williams", { items: [
      { ...proposal("member-james", "James Williams").items[0],
        currentAssignments: reviewAssignments("member-james", updated ? { startsAt: "2026-12-13T15:30:00.000Z" } : {}) },
      { ...proposal("member-james", "James Williams").items[0],
        differenceId: "difference-james-second", kind: "assignment_update",
        purpose: "schedule_change_assignment_update", previousContentKnown: true,
        evidenceState: "exact_content_known", changeIds: ["change-position"], changeFingerprints: ["fingerprint-position"],
        previousAssignments: reviewAssignments("member-james", { serviceName: "Christmas Eve Service",
          serviceDate: "2026-12-24", startsAt: "2026-12-24T20:00:00.000Z", cellKey: "audio::0",
          positionId: "audio", positionName: "Audio" }),
        currentAssignments: reviewAssignments("member-james", { serviceName: "Christmas Eve Service",
          serviceDate: "2026-12-24", startsAt: "2026-12-24T20:00:00.000Z", cellKey: "presentation::0",
          positionId: "presentation", positionName: "Presentation" }),
      },
    ] }),
    proposal("member-sam", "Sam Parker"),
    proposal("member-alex", "Alex Johnson", { channels: {
      email: { eligible: false, reason: "Email notifications are turned off." },
      sms: { eligible: false, reason: "Text consent is not available." },
    } }),
  ],
  blocked: [
    { memberId: "member-casey", name: "Casey Morgan", state: "uncertain", items: [proposal("member-casey", "Casey Morgan").items[0]], pendingCommunications: [{ channel: "email", state: "uncertain" }] },
    { memberId: "member-riley", name: "Riley Morgan", state: "queued", items: [proposal("member-riley", "Riley Morgan").items[0]], pendingCommunications: [{ channel: "email", state: "queued" }] },
  ],
  addressed: [{ memberId: "member-jordan", name: "Jordan Lee", assignments: [{ assignment: reviewAssignments("member-jordan")[0], channels: ["email"], evidenceState: "exact_content_known" }] }],
  reviewContextFingerprint: stale && updated ? "b".repeat(64) : "a".repeat(64),
  communicationEvidenceComplete: true,
});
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
  const reviewPosts = [];
  const confirmationPosts = [];
  const preparedReviews = new Map();
  const operationsBySchedule = new Map();
  const summaryAttempts = new Map();
  const detailAttempts = new Map();
  const stalePosts = new Map();
  let releaseLoading;
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/churches/church-a/team-schedules/**/changes**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    requests.push({ method: request.method(), path: url.pathname });
    const match = url.pathname.match(/team-schedules\/([^/]+)\/changes(.*)$/);
    const scheduleId = decodeURIComponent(match?.[1] || "");
    const routeType = match?.[2] || "";
    if (routeType === "/review" && request.method() === "POST") {
      const body = request.postDataJSON();
      reviewPosts.push({ scheduleId, ...body });
      if (scheduleId === "schedule-stale") {
        const count = (stalePosts.get(scheduleId) || 0) + 1;
        stalePosts.set(scheduleId, count);
        if (count === 1) {
          await route.fulfill({ status: 409, json: { errorMessage: "Schedule updates or communication eligibility changed. Refresh the review before preparing it." } });
          return;
        }
      }
      const channel = body.channel;
      const review = {
        success: true, state: "prepared_review", messageSent: false, scheduleId, channel,
        selectedMemberIds: body.memberIds, selectedVolunteerCount: body.memberIds.length,
        selectedChangeCount: body.memberIds.includes("member-james") ? 2 : 1,
        reviewedAt: new Date().toISOString(), reviewExpiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        reviewToken: `signed-review-token-${reviewPosts.length}`,
        previews: body.memberIds.map((memberId) => ({ memberId,
          memberName: memberId === "member-james" ? "James Williams" : "Sam Parker",
          subject: channel === "email" ? "Schedule update for James" : "",
          body: "Your Sunday Gathering schedule has been updated. Camera 1 · December 13 · 10:00 AM.",
          ...(channel === "sms" ? { smsMeasurement: { characterCount: 84, unitCount: 84, segmentCount: 1, encoding: "gsm7" } } : {}),
          itemCount: memberId === "member-james" ? 2 : 1, evidenceState: "no_matching_evidence",
        })),
        note: "Prepared only; no message sent.",
      };
      preparedReviews.set(scheduleId, review);
      await route.fulfill({ status: 200, json: {
        ...review,
      } });
      return;
    }
    if (routeType === "/confirm" && request.method() === "POST") {
      const body = request.postDataJSON();
      const review = preparedReviews.get(scheduleId);
      assert.equal(body.reviewToken, review?.reviewToken, "confirmation submits the exact signed review");
      confirmationPosts.push({ scheduleId, ...body, channel: review.channel });
      const operationId = `operation-${scheduleId}-${review.channel}`;
      const operation = {
        operationId,
        state: review.channel === "sms" ? "sms_queued" : "pending",
        authorizedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), completedAt: "", retryAt: "",
        progress: { total: review.selectedMemberIds.length, accepted: 0, alreadyCovered: 0,
          queued: review.selectedMemberIds.length, processing: 0, waitingToRetry: 0, suppressed: 0,
          failed: 0, needsReview: 0 },
        recipients: review.selectedMemberIds.map((memberId) => ({ memberId,
          memberName: memberId === "member-james" ? "James Williams" : "Sam Parker", status: "queued" })),
      };
      operationsBySchedule.set(scheduleId, [...(operationsBySchedule.get(scheduleId) || []), operation]);
      await route.fulfill({ status: 200, json: { success: true, operation } });
      return;
    }
    if (routeType === "/operations/recover" && request.method() === "POST") {
      const body = request.postDataJSON();
      const found = (operationsBySchedule.get(scheduleId) || []).find((operation) =>
        preparedReviews.get(scheduleId)?.reviewToken === body.reviewToken);
      await route.fulfill({ status: 200, json: { success: true, found: Boolean(found), ...(found ? { operation: found } : {}) } });
      return;
    }
    if (routeType.startsWith("/operations") && request.method() === "GET") {
      const operationId = routeType.split("/")[2] || "";
      const operations = operationsBySchedule.get(scheduleId) || [];
      if (operationId) {
        const operation = operations.find((row) => row.operationId === operationId);
        await route.fulfill({ status: operation ? 200 : 404,
          json: operation ? { success: true, operation } : { message: "Operation not found" } });
      } else await route.fulfill({ status: 200, json: { success: true, operations } });
      return;
    }
    if (request.method() !== "GET") {
      await route.fulfill({ status: 405, json: { message: "Unsupported request in this fixture." } });
      return;
    }
    const detailsRequest = routeType === "/details";
    if (scheduleId === "schedule-loading" && !detailsRequest) {
      await new Promise((resolve) => { releaseLoading = resolve; });
    }
    if (detailsRequest) detailAttempts.set(scheduleId, (detailAttempts.get(scheduleId) || 0) + 1);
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
    await route.fulfill({ status: 200, json: detailsRequest ? (scheduleId === "schedule-large" ? {
      ...reviewPayload(scheduleId), proposals: [], blocked: [], addressed: [],
      details: largeDetails(scheduleId), reviewContextFingerprint: "c".repeat(64),
    } : reviewPayload(scheduleId, scheduleId === "schedule-stale", scheduleId === "schedule-stale" && detailAttempts.get(scheduleId) > 1)) : {
      success: true,
      scheduleId,
      scheduleRevision: "2026-12-04T12:00:00.000Z",
      state: "ready",
      summary,
    } });
  });

  await page.goto("http://127.0.0.1:3121/e2e/schedule-change-review-fixture.html");
  const review = page.getByRole("button", { name: "Review schedule updates" });
  await review.waitFor();
  assert.match(await page.locator("[aria-labelledby='schedule-change-summary-heading']").innerText(), /5 meaningful changes since publication/);
  await review.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Review schedule updates" });
  await dialog.waitFor();
  await dialog.getByRole("heading", { name: "Updates available for review" }).waitFor();
  assert.match(await dialog.innerText(), /James Williams/);
  assert.match(await dialog.innerText(), /Previously known: Christmas Eve Service.*Audio/);
  assert.match(await dialog.innerText(), /Current: Christmas Eve Service.*Presentation/);
  assert.match(await dialog.innerText(), /Alex Johnson/);
  assert.match(await dialog.innerText(), /Existing communication in progress/);
  assert.match(await dialog.innerText(), /Changes requiring attention/);
  assert.match(await dialog.innerText(), /Already up to date/);
  assert.match(await dialog.innerText(), /Not available by email/);
  assert.match(await dialog.innerText(), /Factual changes since publication/);
  assert.equal(await dialog.getByRole("button", { name: /send|authorize|dismiss|mark reviewed/i }).count(), 0,
    "review preparation exposes no notification dispatch or permanent dismissal control");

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
  assert.equal(await review.evaluate((button) => button === document.activeElement), true, "Escape restores focus to Review schedule updates");

  await review.click();
  const activeDialog = page.getByRole("dialog", { name: "Review schedule updates" });
  await activeDialog.getByRole("heading", { name: "Updates available for review" }).waitFor();
  await activeDialog.getByRole("checkbox", { name: "Include James Williams" }).check();
  await activeDialog.getByRole("button", { name: "Prepare review" }).click();
  await activeDialog.getByRole("heading", { name: "Review prepared" }).waitFor();
  assert.match(await activeDialog.innerText(), /Nothing has been sent/);
  assert.match(await activeDialog.innerText(), /Schedule update for James/);
  assert.match(await activeDialog.innerText(), /10:00 AM/);
  assert.equal(reviewPosts.at(-1).channel, "email");
  assert.deepEqual(reviewPosts.at(-1).memberIds, ["member-james"], "the selected volunteer subset remains exact");
  assert.equal(reviewPosts.at(-1).reviewContextFingerprint, "a".repeat(64));
  assert.equal(reviewPosts.at(-1).scheduleId, "schedule-mixed");
  await activeDialog.getByRole("button", { name: "Confirm email delivery" }).click();
  await activeDialog.getByText(/0 accepted/).waitFor();
  await activeDialog.getByText(/1 pending/).waitFor();
  assert.equal(confirmationPosts.length, 1);
  assert.equal(confirmationPosts[0].channel, "email");

  await activeDialog.getByRole("button", { name: "Refresh", exact: true }).click();
  await activeDialog.getByRole("heading", { name: "Updates available for review" }).waitFor();
  await activeDialog.getByRole("radio", { name: "Text message" }).check();
  assert.match(await activeDialog.innerText(), /Selections were cleared/);
  await activeDialog.getByRole("checkbox", { name: "Include James Williams" }).check();
  await activeDialog.getByRole("button", { name: "Prepare review" }).click();
  await activeDialog.getByText(/Estimated text: 1 segment/).waitFor();
  assert.equal(reviewPosts.at(-1).channel, "sms");
  assert.deepEqual(reviewPosts.at(-1).memberIds, ["member-james"]);
  await activeDialog.getByRole("button", { name: "Confirm text delivery" }).click();
  await activeDialog.getByText(/Text queued/).waitFor();
  assert.equal(confirmationPosts.length, 2);
  assert.equal(confirmationPosts[1].channel, "sms");
  await page.keyboard.press("Escape");
  await activeDialog.waitFor({ state: "detached" });
  await review.click();
  await page.getByText(/Text queued/).waitFor();
  const confirmedHistory = page.getByRole("button", { name: /outcomes/i });
  await confirmedHistory.last().click();
  const recipientOutcome = page.getByRole("dialog", { name: "Review schedule updates" }).getByText("James Williams").first();
  await recipientOutcome.waitFor();
  assert.match(await recipientOutcome.locator("..").innerText(), /Queued/);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Stale review" }).click();
  const staleEntry = page.getByRole("button", { name: "Review schedule updates" });
  await staleEntry.waitFor();
  await staleEntry.click();
  const staleDialog = page.getByRole("dialog", { name: "Review schedule updates" });
  await staleDialog.getByRole("heading", { name: "Updates available for review" }).waitFor();
  await staleDialog.getByRole("checkbox", { name: "Include James Williams" }).check();
  await staleDialog.getByRole("button", { name: "Prepare review" }).click();
  await staleDialog.getByRole("alert").getByText(/Schedule updates or communication eligibility changed/).waitFor();
  await staleDialog.getByRole("button", { name: "Refresh review" }).click();
  await staleDialog.getByRole("heading", { name: "Updates available for review" }).waitFor();
  await staleDialog.getByRole("button", { name: "Prepare review" }).click();
  await staleDialog.getByRole("heading", { name: "Review prepared" }).waitFor();
  assert.equal(reviewPosts.at(-1).reviewContextFingerprint, "b".repeat(64), "refreshed review binds new factual content");
  assert.match(await staleDialog.innerText(), /10:00 AM/);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "No changes" }).click();
  await page.getByRole("dialog", { name: "Review schedule updates" }).waitFor({ state: "detached" });
  await page.getByText("Schedule assignments remain available here while changes are reviewed.").waitFor();
  assert.equal(await page.getByRole("dialog", { name: "Review schedule updates" }).count(), 0,
    "a zero-difference schedule remains closed until an editor opens its review");

  await page.getByRole("button", { name: "Failed summary" }).click();
  await page.getByText("The summary could not be checked. You can still refresh the review.").waitFor();
  assert.equal(await page.getByText(/5 meaningful changes/).count(), 0,
    "a failed summary never becomes a false zero or stale count");
  await page.getByRole("button", { name: "Retry" }).click();
  await page.getByText(/5 meaningful changes since publication/).waitFor();

  await page.getByRole("button", { name: "Loading summary" }).click();
  await page.getByText(/Checking saved schedule changes/).waitFor();
  assert.equal(typeof releaseLoading, "function");
  releaseLoading();
  await page.getByRole("button", { name: "Review schedule updates" }).waitFor();

  await page.getByRole("button", { name: "Large schedule" }).click();
  await page.getByText(/80 meaningful changes since publication/).waitFor();
  await page.getByRole("button", { name: "Review schedule updates" }).click();
  const largeDialog = page.getByRole("dialog", { name: "Review schedule updates" });
  await largeDialog.waitFor();
  await largeDialog.getByText(/Factual changes since publication/).click();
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
  await page.getByRole("button", { name: "Review schedule updates" }).waitFor();

  assert.ok(requests.length > 0);
  assert.ok(requests.every((request) => request.path.includes("/changes") &&
    (request.method === "GET" || (request.method === "POST" &&
      ["/changes/review", "/changes/confirm", "/changes/operations/recover"].some((suffix) => request.path.endsWith(suffix))))),
  "review writes are limited to preparation, explicit confirmation, and lost-response recovery");
  assert.equal(reviewPosts.length, 4, "each preparation request represents one review and none trigger another communication API");
  assert.equal(confirmationPosts.length, 2, "email and SMS require separate explicit confirmations");
  assert.ok(reviewPosts.every((payload) => payload.memberIds.length === 1 && payload.reviewContextFingerprint),
    "each preparation binds an explicit recipient subset and review context");
  assert.deepEqual(errors, []);
  console.log("PASS schedule change review at 360, 390, 768, 1024, 1280, and 1920px; recipient selection, channel-specific previews, stale refresh, exclusions, pending/addressed states, keyboard focus, limited access, and no-dispatch preparation verified");
  console.log(JSON.stringify({ screenshots: screenshotDirectory, layouts, requestCount: requests.length }, null, 2));
} finally {
  await browser?.close();
  await server?.close();
  await rm(buildDirectory, { recursive: true, force: true });
}
