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
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    const body = request.postDataJSON?.() || {};
    apiCalls.push({ method: request.method(), pathname });
    if (pathname.endsWith("/email-review")) {
      const selectedMemberIds = Array.isArray(body.memberIds) ? body.memberIds : [];
      const recipientName = emailRows.find((row) => row.memberId === selectedMemberIds[0])?.memberName || "Grace Rivera";
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        success: true,
        channelAvailable: true,
        unavailableReason: "",
        recipients: emailRows,
        selectedMemberIds,
        counts: { assigned: 3, eligible: 2, selected: selectedMemberIds.length, selectedAssignments: 3, alreadyCovered: 0, emailUnavailable: 1, excluded: 1 },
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
    if (pathname.includes("/email-operations")) {
      if (request.method() === "POST") {
        const selectedIds = emailRows.filter((row) => row.eligible).map((row) => row.memberId);
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
          success: true,
          operation: {
            operationId: "fixture-email-operation", state: "pending",
            authorizedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), completedAt: "", retryAt: "",
            progress: { total: selectedIds.length, accepted: 0, alreadyCovered: 0, queued: selectedIds.length,
              processing: 0, waitingToRetry: 0, suppressed: 0, failed: 0, needsReview: 0 },
            recipients: emailRows.filter((row) => selectedIds.includes(row.memberId)).map((row) => ({
              memberId: row.memberId, memberName: row.memberName, status: "queued",
            })),
          },
        }) });
      } else if (pathname.endsWith("/email-operations")) {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, operations: [] }) });
      } else {
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
          success: true,
          operation: {
            operationId: "fixture-email-operation", state: "pending",
            authorizedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), completedAt: "", retryAt: "",
            progress: { total: 2, accepted: 0, alreadyCovered: 0, queued: 2, processing: 0,
              waitingToRetry: 0, suppressed: 0, failed: 0, needsReview: 0 },
            recipients: emailRows.filter((row) => row.eligible).map((row) => ({
              memberId: row.memberId, memberName: row.memberName, status: "queued",
            })),
          },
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
  await dialog.getByRole("status").filter({ hasText: "Schedule email status · Queued" }).waitFor();
  await dialog.getByText("2 schedule email notifications are queued.").waitFor();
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

  assert.equal(apiCalls.filter(({ pathname }) => pathname.endsWith("/send")).length, 0, "email review never sends without confirmation");
  assert.equal(apiCalls.filter(({ pathname }) => pathname.endsWith("/dispatch")).length, 0, "SMS review never dispatches without confirmation");
  assert.deepEqual(errors, []);
  console.log("PASS unified send workflow: chooser at 360, 390, 768, 1024, 1280, and 1920px; durable email queue confirmation; SMS selection and review; provider-unavailable status; no horizontal overflow; Escape focus restoration; no synchronous email send");
  console.log(JSON.stringify({ screenshots: screenshotDirectory, layouts, apiCalls }, null, 2));
} finally {
  await browser.close();
  await server.close();
}
