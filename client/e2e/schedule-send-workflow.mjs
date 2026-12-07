import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { build, preview } from "vite";

const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const root = process.cwd();
const outDir = resolve(root, "node_modules/.cache/schedule-send-workflow-build");
const screenshotDirectory = resolve(root, "../test-results/schedule-send-workflow");
const viteOptions = {
  configFile: false,
  root,
  plugins: [react()],
  resolve: { alias: { "@": resolve(root, "src") } },
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: { input: resolve(root, "e2e/schedule-send-workflow-fixture.html") },
  },
};

const assignment = (occurrenceId, serviceName, positionName) => ({
  occurrenceId,
  serviceName,
  startsAt: "2026-12-06T15:00:00.000Z",
  positionName,
});
const emailRows = [
  {
    memberId: "member-grace", memberName: "Grace Rivera", eligible: true, reason: "",
    assignmentCount: 2, totalAssignmentCount: 2,
    responseSummary: { accepted: 1, pending: 1, declined: 0 },
    assignments: [assignment("service-dec-06", "Sunday service", "Worship leader"), assignment("service-dec-13", "Sunday service", "Worship leader")],
  },
  {
    memberId: "member-jordan", memberName: "Jordan Lee", eligible: true, reason: "",
    assignmentCount: 1, totalAssignmentCount: 1,
    responseSummary: { accepted: 0, pending: 1, declined: 0 },
    assignments: [assignment("service-dec-06", "Sunday service", "Slides")],
  },
  {
    memberId: "member-casey", memberName: "Casey Morgan", eligible: false, reason: "No valid email address is available.",
    assignmentCount: 0, totalAssignmentCount: 1,
    responseSummary: { accepted: 0, pending: 1, declined: 0 },
    assignments: [assignment("service-dec-06", "Sunday service", "Greeter")],
  },
];
emailRows.push(...Array.from({ length: 13 }, (_, index) => ({
  memberId: `member-extra-${index + 1}`, memberName: `Volunteer ${index + 1}`, eligible: true, reason: "",
  assignmentCount: 1, totalAssignmentCount: 1,
  responseSummary: { accepted: 0, pending: 1, declined: 0 },
  assignments: [assignment("service-dec-06", "Sunday service", `Position ${index + 1}`)],
})));
const smsRows = [
  {
    memberId: "member-grace", memberName: "Grace Rivera", eligible: true, eligibilityStatus: "enabled", exclusionReason: "",
    previousDeliveryStatus: "first_send", status: "preview", intentId: "", segmentCount: 2,
    maskedPhoneNumber: "••• ••• 0412",
    assignments: [
      { occurrenceId: "service-dec-06", serviceName: "Sunday service", serviceDate: "2026-12-06", startsAt: "2026-12-06T15:00:00.000Z", positions: [{ positionId: "worship", positionName: "Worship leader" }] },
      { occurrenceId: "service-dec-13", serviceName: "Sunday service", serviceDate: "2026-12-13", startsAt: "2026-12-13T15:00:00.000Z", positions: [{ positionId: "worship", positionName: "Worship leader" }] },
    ],
  },
  {
    memberId: "member-jordan", memberName: "Jordan Lee", eligible: true, eligibilityStatus: "enabled", exclusionReason: "",
    previousDeliveryStatus: "first_send", status: "preview", intentId: "", segmentCount: 1,
    maskedPhoneNumber: "••• ••• 8026",
    assignments: [{ occurrenceId: "service-dec-06", serviceName: "Sunday service", serviceDate: "2026-12-06", startsAt: "2026-12-06T15:00:00.000Z", positions: [{ positionId: "slides", positionName: "Slides" }] }],
  },
  {
    memberId: "member-casey", memberName: "Casey Morgan", eligible: false, eligibilityStatus: "consent_needed",
    exclusionReason: "SMS consent is needed.", previousDeliveryStatus: "first_send", status: "excluded", intentId: "", segmentCount: 0,
    maskedPhoneNumber: "••• ••• 1190",
    assignments: [{ occurrenceId: "service-dec-06", serviceName: "Sunday service", serviceDate: "2026-12-06", startsAt: "2026-12-06T15:00:00.000Z", positions: [{ positionId: "greeting", positionName: "Greeter" }] }],
  },
];

await mkdir(screenshotDirectory, { recursive: true });
await build(viteOptions);
const server = await preview({
  ...viteOptions,
  preview: { host: "127.0.0.1", port: 3119, strictPort: true },
});
const browser = await chromium.launch({ headless: true });
const apiCalls = [];
let durableOperation = null;
let authorizationPosts = 0;
let activeDetailRefreshAttempts = 0;
let activeOperationUpdated = false;
const makeQueuedOperation = () => {
  const selectedRows = emailRows.filter((row) => row.eligible);
  return {
    operationId: "fixture-email-operation", state: "pending",
    authorizedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), completedAt: "", retryAt: "",
    progress: { total: selectedRows.length, accepted: 0, alreadyCovered: 0, queued: selectedRows.length,
      processing: 0, waitingToRetry: 0, suppressed: 0, failed: 0, needsReview: 0 },
    recipients: selectedRows.map((row) => ({ memberId: row.memberId, memberName: row.memberName,
      status: "queued", approvedAssignmentCount: row.assignmentCount, deliveryAssignmentCount: 0 })),
  };
};
const otherActiveOperation = () => ({
  operationId: "fixture-active-email-operation", state: activeOperationUpdated ? "completed" : "retryable_failure",
  authorizedAt: new Date(Date.now() - 60_000).toISOString(), updatedAt: new Date().toISOString(), completedAt: activeOperationUpdated ? new Date().toISOString() : "", retryAt: "",
  progress: { total: 2, accepted: 1, alreadyCovered: 1, queued: activeOperationUpdated ? 0 : 1,
    processing: 0, waitingToRetry: 0, suppressed: activeOperationUpdated ? 1 : 0, failed: 0, needsReview: 0 },
  recipients: [
    { memberId: "fixture-accepted-member", memberName: "Morgan Bell", status: "accepted",
      approvedAssignmentCount: 2, deliveryAssignmentCount: 2, acceptedAssignmentCount: 2 },
    { memberId: "fixture-refreshed-member", memberName: "Riley Chen", status: activeOperationUpdated ? "suppressed" : "queued",
      reason: activeOperationUpdated ? "Email notifications were turned off after authorization. This recipient was not sent." : "",
      approvedAssignmentCount: 3, alreadyCoveredAssignmentCount: 1, deliveryAssignmentCount: 2,
      suppressedAssignmentCount: activeOperationUpdated ? 2 : 0 },
  ],
});
const olderReviewOperation = () => ({
  operationId: "fixture-review-email-operation", state: "review_required",
  authorizedAt: new Date(Date.now() - 120_000).toISOString(), updatedAt: new Date().toISOString(), completedAt: "", retryAt: "",
  message: "A previous provider result needs confirmation.",
  progress: { total: 2, accepted: 1, alreadyCovered: 0, queued: 0,
    processing: 0, waitingToRetry: 0, suppressed: 0, failed: 0, needsReview: 1 },
  recipients: [
    { memberId: "fixture-review-accepted", memberName: "Jamie Park", status: "accepted", approvedAssignmentCount: 1,
      deliveryAssignmentCount: 1, acceptedAssignmentCount: 1 },
    { memberId: "fixture-review-uncertain", memberName: "Taylor Reed", status: "needsReview",
      reason: "The provider outcome could not be confirmed.", approvedAssignmentCount: 1, deliveryAssignmentCount: 1,
      uncertainAssignmentCount: 1 },
  ],
});
const completedAfterEligibilityRefresh = () => {
  activeOperationUpdated = true;
  return otherActiveOperation();
};
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const body = request.postDataJSON?.() || {};
    apiCalls.push({ method: request.method(), pathname });
    if (pathname.endsWith("/communication-readiness")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        success: true, scheduleId: "fixture-schedule",
        email: { status: "available", message: "Email provider is configured; a live processor run is required.",
          processorMode: "live-required", automaticSettingsRequired: false },
        sms: { status: "requires_setup", message: "Text provider setup is waiting for approval.", automaticSettingsRequired: false },
      }) });
      return;
    }
    if (pathname.endsWith("/email-review")) {
      const selectedMemberIds = Array.isArray(body.memberIds) ? body.memberIds : [];
      const recipientName = emailRows.find((row) => row.memberId === selectedMemberIds[0])?.memberName || "Grace Rivera";
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        success: true,
        channelAvailable: true,
        unavailableReason: "",
        recipients: emailRows,
        selectedMemberIds,
        counts: { assigned: emailRows.length, eligible: emailRows.filter((row) => row.eligible).length,
          selected: selectedMemberIds.length,
          selectedAssignments: emailRows.filter((row) => selectedMemberIds.includes(row.memberId))
            .reduce((total, row) => total + row.assignmentCount, 0),
          alreadyCovered: 0, emailUnavailable: 1, excluded: 1 },
        reviewToken: selectedMemberIds.length ? "fixture-five-minute-review-token" : "",
        preview: selectedMemberIds.length ? {
          recipientMemberId: selectedMemberIds[0],
          recipientName,
          subject: "Your December worship schedule",
          text: `Hi ${recipientName},\n\nYou are scheduled for Sunday service. View your personal response link: [private link].\n\nThank you!`,
          assignmentCount: selectedMemberIds[0] === "member-grace" ? 2 : 1,
        } : null,
        maxRecipientsPerAction: 200,
        reviewExpiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
      }) });
      return;
    }
    if (pathname.endsWith("/email-operations/recover")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        success: true, found: Boolean(durableOperation), ...(durableOperation ? { operation: durableOperation } : {}),
      }) });
      return;
    }
    if (pathname.includes("/email-operations")) {
      if (request.method() === "POST") {
        authorizationPosts += 1;
        durableOperation = makeQueuedOperation();
        if (authorizationPosts === 1) {
          await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({
            success: false, message: "The response was interrupted after authorization may have been saved.",
          }) });
          return;
        }
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
          success: true, operation: durableOperation,
        }) });
      } else if (pathname.endsWith("/email-operations")) {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
          success: true, operations: durableOperation ? [durableOperation, otherActiveOperation(), olderReviewOperation()] : [],
          pages: { active: { hasMore: false, nextCursor: "" }, review: { hasMore: false, nextCursor: "" },
            completed: { hasMore: false, nextCursor: "" } },
        }) });
      } else if (pathname.endsWith("/fixture-active-email-operation")) {
        if (new URL(request.url()).searchParams.get("refresh") === "true" && activeDetailRefreshAttempts++ === 0) {
          await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({
            success: false, message: "The saved status is still available; refreshing it failed once.",
          }) });
          return;
        }
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
          success: true, operation: activeOperationUpdated ? otherActiveOperation() : completedAfterEligibilityRefresh(),
        }) });
      } else if (pathname.endsWith("/fixture-review-email-operation")) {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
          success: true, operation: olderReviewOperation(),
        }) });
      } else {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
          success: true, operation: durableOperation || makeQueuedOperation(),
        }) });
      }
      return;
    }
    if (pathname.endsWith("/initial-sms-recipients")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        success: true, historyComplete: true, dispatchEnabled: false,
        dispatchReadinessMessage: "Text provider setup is waiting for approval. You can review recipients and messages, but sending is unavailable.",
        privacySafe: true, hasPreparedSelection: false, currentBatch: null, recentBatches: [],
        scheduleId: "fixture-schedule", published: true, batchId: "", selectedMemberIds: [], recipients: smsRows,
        summary: { assigned: 3, total: 3, eligible: 2, alreadySent: 0, failed: 0, uncertain: 0, missingConsent: 1, optedOut: 0, missingPhone: 0, ineligible: 1 },
      }) });
      return;
    }
    if (pathname.endsWith("/initial-sms-batch")) {
      const selectedMemberIds = Array.isArray(body.memberIds) ? body.memberIds : [];
      const selectedRows = smsRows.filter((row) => selectedMemberIds.includes(row.memberId));
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        success: true, privacySafe: true,
        batch: {
          batchId: "fixture-prepared-batch", churchId: "fixture-church", scheduleId: "fixture-schedule",
          intentType: "schedule_initial_notification", audienceType: "specific", status: "prepared",
          selectedMemberIds, intentIds: selectedMemberIds.map((id) => `intent-${id}`), approvalVersion: "fixture-approval-version",
          recipients: selectedRows.map((row) => ({
            memberId: row.memberId, memberName: row.memberName, eligible: true, status: "ready", segmentCount: row.segmentCount,
            message: `Hi ${row.memberName}, you are scheduled for Sunday service. Reply here: [private response link]. Reply STOP to opt out.`,
            maskedPhoneNumber: row.maskedPhoneNumber,
            assignments: row.assignments,
          })),
          summary: { requested: selectedMemberIds.length, selected: selectedMemberIds.length, eligible: selectedMemberIds.length, awaitingDispatch: selectedMemberIds.length, alreadySent: 0, excluded: 0, totalSegments: 3, sent: 0, delivered: 0, failed: 0, uncertain: 0, optedOut: 0 },
        },
      }) });
      return;
    }
    if (pathname.endsWith("/send") || pathname.endsWith("/dispatch")) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, notified: 0 }) });
      return;
    }
    throw new Error(`Unexpected fixture API request: ${request.method()} ${pathname}`);
  });

  await page.goto("http://127.0.0.1:3119/e2e/schedule-send-workflow-fixture.html");
  const trigger = page.getByRole("button", { name: "Open unified send" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Send schedule" });
  await dialog.waitFor();
  await dialog.getByText(/Email: Available/).waitFor();
  await dialog.getByText(/Text: Requires setup or approval/).waitFor();
  assert.ok(await dialog.getByRole("button", { name: "Email" }).isVisible());
  assert.ok(await dialog.getByRole("button", { name: "Text message" }).isVisible());
  const layouts = [];
  for (const width of [360, 390, 768, 1024, 1280, 1920]) {
    await page.setViewportSize({ width, height: width <= 390 ? 780 : 900 });
    await page.waitForTimeout(450);
    const measurement = await page.evaluate(() => {
      const element = document.querySelector("[role='dialog']");
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      const channel = Array.from(element.querySelectorAll("button")).find((button) => button.getAttribute("aria-label") === "Email");
      const channelRect = channel?.getBoundingClientRect();
      return {
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        dialog: { x: rect.x, right: rect.right, width: rect.width },
        channel: channelRect ? { x: channelRect.x, right: channelRect.right, height: channelRect.height } : null,
      };
    });
    assert.ok(measurement, `channel chooser should render at ${width}px`);
    assert.ok(measurement.dialog.x >= -1 && measurement.dialog.right <= width + 1, `drawer fits at ${width}px: ${JSON.stringify(measurement.dialog)}`);
    assert.ok(measurement.channel && measurement.channel.height >= 44, `channel target is touch-sized at ${width}px`);
    assert.ok(measurement.channel.x >= -1 && measurement.channel.right <= width + 1, `channel control fits at ${width}px`);
    assert.ok(measurement.documentWidth <= width + 1, `no horizontal page overflow at ${width}px`);
    layouts.push(measurement);
    await page.screenshot({ path: resolve(screenshotDirectory, `channel-chooser-${width}.png`) });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await dialog.getByRole("button", { name: "Email" }).click();
  await dialog.getByRole("heading", { name: "Review schedule email" }).waitFor();
  await dialog.getByRole("checkbox", { name: "Grace Rivera" }).waitFor();
  await dialog.getByText(/15 selected/).waitFor();
  await dialog.getByText("No valid email address is available.", { exact: true }).waitFor();
  const excludedSummary = dialog.getByText("Excluded volunteers (1)");
  if (await excludedSummary.isVisible()) await excludedSummary.click();
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.waitForTimeout(450);
    assert.ok(await dialog.getByRole("button", { name: "Review email" }).isVisible());
    assert.ok(await dialog.getByRole("checkbox", { name: "Grace Rivera" }).isChecked());
    assert.ok(await dialog.getByRole("checkbox", { name: "Jordan Lee" }).isChecked());
    assert.ok(await dialog.getByRole("checkbox", { name: "Casey Morgan" }).isDisabled());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `email selection has no horizontal overflow at ${width}px`);
    await page.screenshot({ path: resolve(screenshotDirectory, `email-recipients-${width}.png`) });
  }
  await dialog.getByRole("button", { name: "Review email" }).click();
  await dialog.getByRole("button", { name: "Confirm and queue email" }).waitFor();
  assert.match(await dialog.innerText(), /provider acceptance does not confirm inbox delivery/i);
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.waitForTimeout(450);
    assert.ok(await dialog.getByRole("button", { name: "Confirm and queue email" }).isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `email preview has no horizontal overflow at ${width}px`);
    await page.screenshot({ path: resolve(screenshotDirectory, `email-preview-${width}.png`) });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const emailConfirmButton = dialog.getByRole("button", { name: "Confirm and queue email" });
  await page.waitForTimeout(450);
  const emailConfirmBounds = await emailConfirmButton.boundingBox();
  assert.ok(emailConfirmBounds && emailConfirmBounds.y + emailConfirmBounds.height <= 844, `email confirmation action stays visible on a phone-sized viewport: ${JSON.stringify(emailConfirmBounds)}`);
  await page.screenshot({ path: resolve(screenshotDirectory, "email-confirm-action-390.png") });
  await emailConfirmButton.click();
  await dialog.getByRole("button", { name: "Check email status" }).waitFor();
  await dialog.getByRole("button", { name: "Check email status" }).click();
  await dialog.getByRole("status").filter({ hasText: "Schedule email status · Queued" }).waitFor();
  await dialog.getByText("The reviewed email operation was found. Its current status is shown below.").waitFor();
  const emailOperationStatus = dialog.getByRole("status").filter({ hasText: "Schedule email status" });
  await emailOperationStatus.scrollIntoViewIfNeeded();
  assert.match(await emailOperationStatus.innerText(), /Queued\s*15/);
  assert.equal(await dialog.getByText("Request failed", { exact: true }).count(), 0,
    "a successful recovery clears the uncertain authorization error");
  assert.equal(authorizationPosts, 1, "lost confirmation is recovered without a second authorization request");
  assert.equal(apiCalls.filter(({ method, pathname }) => method === "POST" && pathname.endsWith("/email-operations")).length, 1,
    "explicit confirmation creates a durable operation through the queue endpoint");
  assert.equal(apiCalls.filter(({ pathname }) => pathname.endsWith("/send")).length, 0,
    "the browser flow no longer dispatches email synchronously");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "queued status has no horizontal overflow on mobile");
  await page.screenshot({ path: resolve(screenshotDirectory, "email-queued-390.png") });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.equal(await trigger.evaluate((button) => button === document.activeElement), true, "Escape restores focus to the send trigger");

  await trigger.click();
  const reopenedDialog = page.getByRole("dialog", { name: "Send schedule" });
  await reopenedDialog.waitFor();
  await reopenedDialog.getByRole("button", { name: "Email" }).click();
  await reopenedDialog.getByText(/Schedule email status.*Queued/).waitFor();
  assert.equal(authorizationPosts, 1, "reopening discovers the same durable operation");
  await page.keyboard.press("Escape");
  await reopenedDialog.waitFor({ state: "detached" });

  await trigger.click();
  const smsDialog = page.getByRole("dialog", { name: "Send schedule" });
  await smsDialog.getByRole("button", { name: "Text message" }).click();
  await smsDialog.getByRole("heading", { name: "Send schedule text messages" }).waitFor();
  const readiness = await smsDialog.getByRole("status").filter({ hasText: "Text provider setup is waiting for approval" });
  await readiness.waitFor();
  await smsDialog.getByRole("list", { name: "Schedule volunteers" }).waitFor();
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.waitForTimeout(450);
    assert.ok(await readiness.isVisible(), `provider readiness is visible before message review at ${width}px`);
    assert.ok(await smsDialog.getByRole("button", { name: "Review 2 messages" }).isVisible());
    assert.ok(await smsDialog.getByText("Text message consent needed").isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `SMS selection has no horizontal overflow at ${width}px`);
    await page.screenshot({ path: resolve(screenshotDirectory, `sms-recipients-${width}.png`) });
  }
  await smsDialog.getByRole("button", { name: "Review 2 messages" }).click();
  await smsDialog.getByRole("heading", { name: /Review messages · December 2026/ }).waitFor();
  const unavailableButton = smsDialog.getByRole("button", { name: "Sending unavailable" });
  await unavailableButton.waitFor();
  assert.equal(await unavailableButton.isDisabled(), true, "SMS confirmation stays disabled while provider approval is pending");
  const smsMessageDetail = smsDialog.locator('section[aria-labelledby="batch-review-heading"] details').first();
  await smsMessageDetail.locator("summary").click();
  const smsMessage = smsDialog.getByText(/Hi Grace Rivera, you are scheduled for Sunday service/);
  if (!(await smsMessage.isVisible())) console.log(`SMS review text after opening preview: ${(await smsDialog.innerText()).slice(-1800)}`);
  assert.ok(await smsMessage.isVisible());
  const smsReviewHeading = smsDialog.getByRole("heading", { name: /Review messages · December 2026/ });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await smsReviewHeading.scrollIntoViewIfNeeded();
    await page.waitForTimeout(450);
    assert.ok(await unavailableButton.isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `SMS preview has no horizontal overflow at ${width}px`);
    await page.screenshot({ path: resolve(screenshotDirectory, `sms-preview-${width}.png`) });
  }
  await page.keyboard.press("Escape");
  await smsDialog.waitFor({ state: "detached" });
  assert.equal(await trigger.evaluate((button) => button === document.activeElement), true, "Escape restores focus after SMS review");

  await page.getByRole("button", { name: "Open communication history" }).click();
  const historyDialog = page.getByRole("dialog", { name: "Schedule messages" });
  await historyDialog.waitFor();
  const operationHistory = historyDialog.getByRole("region", { name: "Other schedule email operations" });
  await operationHistory.waitFor();
  await operationHistory.getByText(/Earlier schedule email - Waiting to retry - 1 accepted, 1 queued/).waitFor();
  await operationHistory.getByText(/Earlier schedule email - Needs review - 1 accepted, 0 queued/).waitFor();
  const activeOperationDetails = operationHistory.locator("details").filter({ hasText: "Waiting to retry" }).first();
  await activeOperationDetails.locator("summary").click();
  await activeOperationDetails.getByText(/Morgan Bell.*accepted by provider/).waitFor();
  await activeOperationDetails.getByText(/Riley Chen.*queued/).waitFor();
  await activeOperationDetails.getByText("3 approved · 1 already covered · 2 in this email").waitFor();
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.waitForTimeout(450);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `operation details have no horizontal overflow at ${width}px`);
    await page.screenshot({ path: resolve(screenshotDirectory, `email-operation-history-${width}.png`) });
  }
  await activeOperationDetails.getByRole("button", { name: "Refresh operation details" }).click();
  await historyDialog.getByText(/Status could not refresh; the operation remains saved\./).waitFor();
  await operationHistory.getByText(/Earlier schedule email - Waiting to retry - 1 accepted, 1 queued/).waitFor();
  await activeOperationDetails.getByText(/Riley Chen.*queued/).waitFor();
  await activeOperationDetails.getByRole("button", { name: "Refresh operation details" }).click();
  await operationHistory.getByText(/Earlier schedule email - Complete - 1 accepted, 0 queued/).waitFor();
  await operationHistory.getByText(/Riley Chen.*not sent.*Email notifications were turned off after authorization/i).waitFor();
  await operationHistory.getByText(/Morgan Bell.*accepted by provider/).waitFor();
  assert.equal(await historyDialog.getByText(/Status could not refresh; the operation remains saved\./).count(), 0,
    "a successful explicit refresh clears the transient failure while preserving updated eligibility");

  const reviewOperationDetails = operationHistory.locator("details").filter({ hasText: "Needs review" }).first();
  await reviewOperationDetails.locator("summary").click();
  await reviewOperationDetails.getByText(/Taylor Reed.*needs review.*provider outcome could not be confirmed/).waitFor();
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.waitForTimeout(450);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `review-needed operation details have no horizontal overflow at ${width}px`);
    await page.screenshot({ path: resolve(screenshotDirectory, `email-operation-review-${width}.png`) });
  }
  await page.keyboard.press("Escape");
  await historyDialog.waitFor({ state: "detached" });

  assert.equal(apiCalls.filter(({ pathname }) => pathname.endsWith("/send")).length, 0, "email review never sends without confirmation");
  assert.equal(apiCalls.filter(({ pathname }) => pathname.endsWith("/dispatch")).length, 0, "SMS review never dispatches without confirmation");
  assert.deepEqual(errors, []);
  console.log("PASS unified send workflow: chooser readiness at 360, 390, 768, 1024, 1280, and 1920px; 15-recipient durable email queue; lost confirmation recovery and reopening discovery; multiple active and older review-needed operation discovery; partial coverage, accepted, queued, updated eligibility, transient refresh failure and recovery; SMS selection and review; no horizontal overflow; Escape focus restoration; no synchronous email send");
  console.log(JSON.stringify({ screenshots: screenshotDirectory, layouts, apiCalls }, null, 2));
} finally {
  await browser.close();
  await server.close();
}
