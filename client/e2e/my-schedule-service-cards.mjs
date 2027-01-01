import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { build, preview } from "vite";
import react from "@vitejs/plugin-react";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const root = process.cwd();
const outDir = resolve(root, "node_modules/.cache/my-schedule-service-cards-build");
const viteOptions = {
  configFile: false,
  root,
  plugins: [
    {
      name: "my-schedule-card-visual-fixture",
      enforce: "pre",
      load(id) {
        const path = id.replaceAll("\\", "/");
        if (path.endsWith("/src/hooks/index.ts")) {
          return `const state={undoable:{present:{preferences:{scrollbarWidth:'8px'}}}};
            export const useSelector=(selector)=>selector(state);
            export const useDispatch=()=>()=>{};
            export const useWindowWidth=()=>1280;
            export const useSyncRemoteTimers=()=>{};
            export const useSyncMonitorSettings=()=>{};
            export const useSyncOnReconnect=()=>{};
            export const useMediaSelection=()=>null;
            export const useFirebaseValueWithRetry=()=>({value:null,loading:false,error:null});`;
        }
        if (path.endsWith("/src/context/toastContext.tsx")) {
          return `import { createContext } from "react";
            export const ToastContext=createContext(null);
            export const useToast=()=>({showToast:()=>"fixture-toast",removeToast:()=>{}});
            export const ToastProvider=({children})=>children;`;
        }
        if (path.endsWith("/src/components/HomeToolbarMenu/HomeToolbarMenu.tsx")) {
          return `import React from "react";
            export default function HomeToolbarMenu(){return <button type="button" aria-label="Open menu" className="min-h-11 rounded px-3 text-sm">Menu</button>}`;
        }
        if (path.endsWith("/src/containers/Toolbar/ToolbarElements/UserSection.tsx")) {
          return `import React from "react";
            export default function UserSection(){return <button type="button" aria-label="Account" className="min-h-11 rounded px-3 text-sm">Jordan</button>}`;
        }
      },
    },
    react(),
  ],
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(root, "e2e/my-schedule-service-cards-fixture.html"),
    },
  },
  resolve: { alias: { "@": resolve(root, "src") } },
};

await build(viteOptions);
const server = await preview({
  ...viteOptions,
  preview: { host: "127.0.0.1", port: 3117, strictPort: true },
});
const browser = await chromium.launch({ headless: true });
const browserMeasurements = [];
try {
  const rangeReviewDirectory = resolve(root, "e2e/visual-review/my-schedule-range");
  await mkdir(rangeReviewDirectory, { recursive: true });
  for (const viewport of [
    { width: 320, height: 640, expectedColumns: 1 },
    { width: 375, height: 760, expectedColumns: 1 },
    { width: 390, height: 844, expectedColumns: 1 },
    { width: 430, height: 844, expectedColumns: 1 },
    { width: 768, height: 900, expectedColumns: 2 },
    { width: 1024, height: 900, expectedColumns: 3 },
    { width: 1280, height: 900, expectedColumns: 4 },
    { width: 1920, height: 1080, expectedColumns: 4 },
  ]) {
    const page = await browser.newPage({ viewport, timezoneId: "UTC" });
    await page.clock.setFixedTime(new Date("2098-12-01T12:00:00.000Z"));
    const acceptedAssignments = new Map();
    const responseRequests = [];
    const scheduleResponses = [];
    await page.route("**/api/churches/fixture-church/my-team-assignments**", async (route) => {
      const allOccurrences = Array.from({ length: 6 }, (_, index) => {
        const startsAt = new Date(Date.UTC(2098, 11, 19 + index * 2, 15)).toISOString();
        const occurrenceId = `service-${index + 1}@${startsAt}`;
        const camera = {
          memberId: "fixture-member",
          name: "Jordan Ray",
          isMe: true,
          scheduleId: `schedule-${index + 1}`,
          teamId: "media",
          teamName: "Media",
          positionId: "camera",
          positionName: index === 2
            ? "Camera - Stationary and Shoulder Rig (Long Position Name)"
            : "Camera - Stationary",
          columnKey: "camera::0",
          isPrimary: true,
          response: index === 0 ? "accepted" : index === 3 ? "declined" : "pending",
        };
        const cameraKey = `${camera.scheduleId}\u0000${occurrenceId}\u0000${camera.columnKey}`;
        const serving = [
          { ...camera, response: acceptedAssignments.get(cameraKey) || camera.response },
          {
            memberId: "",
            name: index === 0 ? "Ada December 19" : `Teammate ${index + 1}`,
            isMe: false,
            scheduleId: `schedule-${index + 1}`,
            teamId: "media",
            teamName: "Media",
            positionId: "sound",
            positionName: "Sound",
            columnKey: "sound::0",
            isPrimary: true,
          },
        ];
        if (index === 0) {
          const audio = {
            memberId: "fixture-member",
            name: "Jordan Ray",
            isMe: true,
            scheduleId: "schedule-1-audio",
            teamId: "audio",
            teamName: "Audio",
            positionId: "audio-engineer",
            positionName: "Audio Engineer",
            columnKey: "audio-engineer::0",
            isPrimary: true,
            response: "pending",
          };
          const audioKey = `${audio.scheduleId}\u0000${occurrenceId}\u0000${audio.columnKey}`;
          serving.push({ ...audio, response: acceptedAssignments.get(audioKey) || audio.response });
          serving.push({
            memberId: "fixture-member",
            name: "Jordan Ray",
            isMe: true,
            scheduleId: `schedule-${index + 1}`,
            teamId: "media",
            teamName: "Media",
            positionId: "stage-manager",
            positionName: "Stage manager",
            columnKey: "stage-manager::0",
            isPrimary: false,
          });
        }
        return {
          occurrenceId,
          serviceIds: index === 0 ? ["service-1", "service-2"] : [`service-${index + 1}`],
          name: index === 0
            ? "Sabbath Service & Second Worship Gathering with Choir"
            : `Fixture Service ${index + 1}`,
          date: startsAt.slice(0, 10),
          startsAt,
          plan: index === 0 || index === 1
            ? { planId: `fixture-plan-${index + 1}`, name: "Fixture plan", sections: [{ name: "Welcome", elements: [{ type: "free", title: "Plan item" }] }] }
            : null,
          serving,
        };
      });
      const requestUrl = new URL(route.request().url());
      const query = requestUrl.searchParams;
      const targetOccurrenceId = query.get("occurrenceId");
      const detail = query.get("detail");
      const search = (query.get("search") || "").trim().toLocaleLowerCase();
      const occurrences = allOccurrences
        .filter((item) => !targetOccurrenceId || item.occurrenceId === targetOccurrenceId)
        .filter((item) => !query.get("start") || item.date >= query.get("start"))
        .filter((item) => !query.get("end") || item.date <= query.get("end"))
        .filter((item) => !search || [
          item.name,
          ...item.serving.flatMap((person) => [person.name, person.positionName]),
          ...(item.plan?.sections || []).flatMap((section) => [
            section.name,
            ...(section.elements || []).map((element) => element.title),
          ]),
        ].some((value) => String(value || "").toLocaleLowerCase().includes(search)))
        .map((item) => {
          const hasPlan = Boolean(item.plan);
          if (detail === "roster") {
            return { ...item, hasPlan, plan: null, plans: [] };
          }
          if (detail === "plan") {
            return {
              ...item,
              serving: item.serving.filter((person) => person.isMe),
              hasPlan,
              plans: item.plan ? [item.plan] : [],
            };
          }
          if (query.get("summary") === "true") {
            return {
              ...item,
              serving: item.serving.filter((person) => person.isMe),
              hasPlan,
              plan: null,
              plans: [],
            };
          }
          return item;
        });
      const responseBody = JSON.stringify({
        success: true,
        serviceTimeZone: "UTC",
        member: {
          memberId: "fixture-member",
          churchId: "fixture-church",
          firstName: "Jordan",
          lastName: "Ray",
          blockoutDates: [],
          updatedAt: "2098-01-01T00:00:00.000Z",
        },
        occurrences,
      });
      scheduleResponses.push({
        occurrenceId: targetOccurrenceId,
        detail: detail || "list",
        summary: query.get("summary") === "true",
        bytes: new TextEncoder().encode(responseBody).byteLength,
      });
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: responseBody,
      });
    });
    await page.route("**/api/churches/fixture-church/my-assignments/respond", async (route) => {
      const body = route.request().postDataJSON();
      responseRequests.push(body);
      acceptedAssignments.set(
        `${body.scheduleId}\u0000${body.occurrenceId}\u0000${body.cellKey}`,
        body.response,
      );
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ success: true, response: body.response }),
      });
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("requestfailed", (request) => errors.push(`${request.url()}: ${request.failure()?.errorText || "request failed"}`));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    await page.route("**/api/version", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ version: "2.41.2", minSupportedWebVersion: null }),
    }));
    const browserStartedAt = Date.now();
    await page.goto("http://127.0.0.1:3117/e2e/my-schedule-service-cards-fixture.html");
    const cardLists = page.getByRole("list", { name: "My scheduled services" });
    await cardLists.first().waitFor();
    await page.getByRole("button", { name: /Open Sabbath Service/ }).waitFor();
    await page.getByRole("button", { name: /Accept Camera - Stationary/ }).first().waitFor();
    const usableCardsMs = Date.now() - browserStartedAt;
    const primaryNavigation = page.getByRole("navigation", { name: "Primary navigation" });
    if (viewport.width < 1024) {
      await primaryNavigation.waitFor();
      const scheduleLink = primaryNavigation.getByRole("link", { name: "Schedule" });
      assert.equal(await scheduleLink.getAttribute("aria-current"), "page",
        "signed-in My Schedule should mark Schedule as active");
      const scheduleLinkBounds = await scheduleLink.boundingBox();
      assert.ok(scheduleLinkBounds && scheduleLinkBounds.height >= 44,
        "Schedule should retain a comfortable touch target");
    } else {
      assert.equal(await primaryNavigation.count(), 0,
        "desktop My Schedule should keep the existing desktop navigation");
    }
    const plansCards = page.getByRole("list", { name: "Plans service card preview" });
    assert.equal(await plansCards.locator(":scope > li").count(), 3,
      "Plans preview should cover long, short, and Today card states");

    const planUpNextButton = page.getByRole("button", {
      name: /Open plan preview for Sabbath Service & Second Worship Gathering/,
    });
    const dateColumn = planUpNextButton.locator("time").first();
    const dateBounds = await dateColumn.boundingBox();
    const combinedName = planUpNextButton.getByText("Sabbath Service & Second Worship Gathering");
    const combinedNameBounds = await combinedName.boundingBox();
    const planReadyBounds = await planUpNextButton.locator("svg").boundingBox();
    assert.ok(dateBounds && combinedNameBounds && planReadyBounds);
    assert.ok(dateBounds.width >= 42 && dateBounds.width <= 48,
      `date column should be 42-48px wide at ${viewport.width}px`);
    assert.ok(combinedNameBounds.x >= dateBounds.x + dateBounds.width + 5,
      "service information should sit to the right of the date column");
    assert.ok(combinedNameBounds.x + combinedNameBounds.width <= planReadyBounds.x,
      "long service names should not overlap the status marker");
    assert.equal(await planUpNextButton.locator("time").count(), 1,
      "a grouped plan card with shared time should keep that time hidden");

    const shortPlanButton = page.getByRole("button", { name: "Open plan preview for Power Up" });
    const shortNameBounds = await shortPlanButton.getByText("Power Up").boundingBox();
    const shortTimeBounds = await shortPlanButton.getByText("3:00 PM").boundingBox();
    assert.ok(shortNameBounds && shortTimeBounds);
    assert.ok(shortTimeBounds.y >= shortNameBounds.y + shortNameBounds.height - 1,
      "service time should appear below the service name");
    const readyPlanClass = await plansCards.locator(":scope > li").nth(1)
      .locator("article").getAttribute("class");
    assert.match(readyPlanClass || "", /border-emerald-500\/30/,
      "Plans should retain its green plan-ready treatment");
    assert.ok(await page.getByRole("button", { name: /Open plan preview for Easter Sunday, today/i }).count());

    const previewCard = page.getByTestId("plan-card-preview");
    if (await previewCard.count()) await previewCard.evaluate((element) => element.remove());
    if (viewport.width === 390 || viewport.width === 1280) {
      const label = viewport.width === 390 ? "mobile-390" : "desktop-1280";
      await page.screenshot({
        path: resolve(rangeReviewDirectory, `my-schedule-range-${label}.png`),
        fullPage: false,
      });
    }

    const grid = cardLists.locator(":scope > li");
    assert.equal(await grid.count(), 6, "all assigned services should render");

    await page.getByRole("button", { name: "Filters and organize", exact: true }).click();
    const organize = page.getByRole("group", { name: "Organize services" });
    const byMonth = organize.getByRole("button", { name: "By month" });
    const byService = organize.getByRole("button", { name: "By service" });
    assert.equal(await byMonth.getAttribute("aria-pressed"), "true",
      "My Schedule should start grouped by month");
    assert.ok(await page.getByRole("heading", { name: "December 2098", exact: true }).count(),
      "month grouping should show the month heading");
    await byService.click();
    assert.equal(await byService.getAttribute("aria-pressed"), "true",
      "the compact Organize toggle should select service grouping");
    assert.ok(await page.getByRole("heading", { name: "Fixture Service 2", exact: true }).count(),
      "service grouping should show service headings");
    await byMonth.click();

    const cardRows = await grid.evaluateAll((items) => items.map((item) => {
      const box = item.getBoundingClientRect();
      return { x: Math.round(box.x), y: Math.round(box.y) };
    }));
    const rowCounts = new Map();
    cardRows.forEach(({ y }) => rowCounts.set(y, (rowCounts.get(y) || 0) + 1));
    const actualColumns = Math.max(...rowCounts.values());
    assert.equal(actualColumns, viewport.expectedColumns,
      `expected ${viewport.expectedColumns} card columns at ${viewport.width}px`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true,
      `page should not overflow horizontally at ${viewport.width}px`);

    const longPosition = page.getByText("Camera - Stationary and Shoulder Rig (Long Position Name)");
    const positionBox = await longPosition.boundingBox();
    assert.ok(positionBox && positionBox.height > 16,
      `long positions should wrap at ${viewport.width}px`);
    const longCardBox = await grid.nth(2).locator("article").boundingBox();
    assert.ok(longCardBox && positionBox && positionBox.x >= longCardBox.x &&
      positionBox.x + positionBox.width <= longCardBox.x + longCardBox.width,
    `long positions should remain within their card at ${viewport.width}px`);
    assert.ok(longCardBox && positionBox && positionBox.width >= longCardBox.width * 0.75,
      `assignment positions should use the card width at ${viewport.width}px`);
    const longAccept = await grid.nth(2).getByRole("button", { name: /Accept Camera/ }).boundingBox();
    assert.ok(longAccept && positionBox && positionBox.y + positionBox.height <= longAccept.y,
      `assignment responses should sit below the position at ${viewport.width}px`);

    const acceptedCard = grid.nth(0);
    const acceptedPosition = await acceptedCard.getByText("Camera - Stationary", { exact: true }).boundingBox();
    const acceptedStatus = await acceptedCard.getByText("Accepted", { exact: true }).boundingBox();
    const changeResponse = await acceptedCard.getByRole("button", { name: /Change your response/ }).boundingBox();
    assert.ok(acceptedPosition && acceptedStatus && changeResponse);
    assert.ok(acceptedStatus.y >= acceptedPosition.y + acceptedPosition.height - 1,
      "saved response status should appear below the position");
    const acceptedStatusCenter = acceptedStatus.y + acceptedStatus.height / 2;
    const changeResponseCenter = changeResponse.y + changeResponse.height / 2;
    assert.ok(Math.abs(changeResponseCenter - acceptedStatusCenter) <= 2,
      "Change response should share the status row");
    assert.ok(changeResponse.x > acceptedStatus.x,
      "Change response should align to the right of the status");

    const pendingCard = grid.nth(1);
    const pendingPosition = await pendingCard.getByText("Camera - Stationary", { exact: true }).boundingBox();
    const pendingAccept = await pendingCard.getByRole("button", { name: /Accept Camera - Stationary/i }).boundingBox();
    const pendingDecline = await pendingCard.getByRole("button", { name: /Decline Camera - Stationary/i }).boundingBox();
    assert.ok(pendingPosition && pendingAccept && pendingDecline);
    assert.ok(Math.abs(pendingAccept.y - pendingDecline.y) <= 2,
      "Accept and Decline should share the response row");
    assert.ok(pendingAccept.y >= pendingPosition.y + pendingPosition.height - 1,
      "response buttons should remain below their assignment");
    assert.ok(Math.abs(pendingAccept.width - pendingDecline.width) <= 1,
      "Accept and Decline buttons should have equal widths");
    if (viewport.width >= 768) {
      assert.ok(pendingAccept.height <= 36,
        "desktop response buttons should remain compact");
    }

    const acceptButton = page.getByRole("button", { name: /Accept Camera - Stationary/i }).first();
    const acceptBox = await acceptButton.boundingBox();
    assert.ok(acceptBox);
    assert.ok(acceptBox.height >= (viewport.width < 768 ? 43 : 32),
      `response buttons should have a comfortable target at ${viewport.width}px`);

    const firstResponse = page.getByText("Accepted");
    assert.equal(await firstResponse.evaluate((element) => element.tagName.toLowerCase()), "span",
      "saved response chips must not be interactive controls");
    assert.equal(await page.getByText("Declined").count(), 1,
      "My Schedule should retain the declined response state");
    const planBorder = await grid.nth(1).locator("article").evaluate((element) => getComputedStyle(element).borderTopColor);
    const neutralBorder = await grid.nth(2).locator("article").evaluate((element) => getComputedStyle(element).borderTopColor);
    assert.equal(planBorder, neutralBorder,
      "plan availability on My Schedule should not use the Accepted green border");

    if (viewport.width >= 1280) {
      const ordinaryCard = grid.nth(2).locator("article");
      const openButton = ordinaryCard.getByRole("button", { name: /Open Fixture Service 3/ });
      const ordinaryBorder = await ordinaryCard.evaluate((element) => getComputedStyle(element).borderTopColor);
      await openButton.hover();
      const openHoverBorder = await ordinaryCard.evaluate((element) => getComputedStyle(element).borderTopColor);
      assert.notEqual(openHoverBorder, ordinaryBorder, "hovering the open action should highlight its card");
      await ordinaryCard.getByRole("button", { name: /Accept Camera - Stationary/i }).hover();
      const responseHoverBorder = await ordinaryCard.evaluate((element) => getComputedStyle(element).borderTopColor);
      assert.equal(responseHoverBorder, ordinaryBorder,
        "hovering response controls should not trigger the card open-action hover style");
      await openButton.evaluate((button) => button.focus({ preventScroll: true, focusVisible: true }));
      const focusBorder = await ordinaryCard.evaluate((element) => getComputedStyle(element).borderTopColor);
      assert.notEqual(focusBorder, ordinaryBorder, "keyboard focus should visibly highlight the open action card");
    }

    const rosterStartedAt = Date.now();
    await page.getByRole("button", { name: /Open Sabbath Service/ }).click();
    const serviceHeading = page.getByRole("heading", {
      name: "Sabbath Service & Second Worship Gathering with Choir",
    });
    await serviceHeading.waitFor();
    const scheduleTabsAfterRoster = page.getByRole("tab", { name: "Schedule" }).locator("..");
    const scheduleTabsBoxAfterRoster = await scheduleTabsAfterRoster.boundingBox();
    const detailBox = await page.locator("[role=tabpanel]").first().boundingBox();
    assert.ok(scheduleTabsBoxAfterRoster && detailBox);
    if (viewport.width < 768) {
      assert.ok(Math.abs(scheduleTabsBoxAfterRoster.width - detailBox.width) <= 1,
        "mobile Schedule tabs should use the full available width");
    } else {
      assert.ok(scheduleTabsBoxAfterRoster.width < detailBox.width * 0.6,
        "desktop Schedule tabs should stay compact and left-aligned");
    }
    const scheduleTab = page.getByRole("tabpanel", { name: "Schedule" });
    assert.ok(await scheduleTab.getByText("Ada December 19", { exact: true }).count());
    await scheduleTab.getByText("Ada December 19", { exact: true }).waitFor();
    const rosterReadyMs = Date.now() - rosterStartedAt;
    assert.ok(await scheduleTab.getByText("Audio Engineer", { exact: true }).count());
    assert.ok(await scheduleTab.getByText("Stage manager", { exact: true }).count());
    assert.equal(await scheduleTab.getByText("Fixture Service 2", { exact: true }).count(), 0,
      "selected-service roster should not show another service");
    assert.equal(await scheduleTab.getByText("Sabbath Service & Second Worship Gathering with Choir", { exact: true }).count(), 0,
      "the roster should not repeat the service name shown above it");
    assert.equal(await page.getByText("Accepted", { exact: true }).count(), 1,
      "the saved acceptance should remain visible in the shared service context");
    assert.equal(await page.getByRole("button", { name: /Accept Stage manager/i }).count(), 0,
      "shadow assignments should not receive active response controls");

    const acceptAudio = page.getByRole("button", { name: "Accept Audio Engineer · Audio" });
    const declineAudio = page.getByRole("button", { name: "Decline Audio Engineer · Audio" });
    const acceptAudioBounds = await acceptAudio.boundingBox();
    const declineAudioBounds = await declineAudio.boundingBox();
    assert.ok(acceptAudioBounds && declineAudioBounds);
    assert.ok(acceptAudioBounds.height >= (viewport.width < 768 ? 44 : 32),
      `Accept should keep a usable target at ${viewport.width}px`);
    if (viewport.width < 768) {
      assert.ok(Math.abs(acceptAudioBounds.width - declineAudioBounds.width) <= 1,
        `mobile response buttons should have equal widths at ${viewport.width}px`);
      assert.ok(Math.abs(acceptAudioBounds.y - declineAudioBounds.y) <= 1,
        `mobile response buttons should share a row at ${viewport.width}px`);
      const actionContainer = await acceptAudio.locator("..").boundingBox();
      assert.ok(actionContainer && actionContainer.width >= viewport.width - 40,
        `mobile response actions should fill the available width at ${viewport.width}px`);
    } else {
      assert.ok(acceptAudioBounds.height <= 36,
        `desktop response controls should remain compact at ${viewport.width}px`);
    }
    await acceptAudio.click();
    await page.getByText("Accepted", { exact: true }).nth(1).waitFor();
    assert.deepEqual(responseRequests, [{
      scheduleId: "schedule-1-audio",
      occurrenceId: "service-1@2098-12-19T15:00:00.000Z",
      cellKey: "audio-engineer::0",
      response: "accepted",
    }], "accept should target only the selected service's authorized assignment");
    assert.ok(await page.getByRole("button", { name: /Change your response for Camera - Stationary · Media/ }).count(),
      "accepting one personal assignment should leave the other response unchanged");
    const planStartedAt = Date.now();
    await page.getByRole("tab", { name: "Service plan" }).click();
    await serviceHeading.waitFor();
    const servicePlanTab = page.getByRole("tabpanel", { name: "Service plan" });
    const planReading = servicePlanTab.getByTestId("service-public-reading-width");
    await planReading.waitFor();
    const planReadyMs = Date.now() - planStartedAt;
    const planReadingBounds = await planReading.boundingBox();
    const planTabBounds = await servicePlanTab.boundingBox();
    assert.ok(planReadingBounds && planTabBounds);
    assert.ok(Math.abs(planReadingBounds.x + planReadingBounds.width / 2 -
      (planTabBounds.x + planTabBounds.width / 2)) <= 1,
    `embedded My Schedule plan should center its reading width at ${viewport.width}px`);
    assert.equal(await servicePlanTab.getByRole("heading", { name: "Fixture plan" }).count(), 0,
      "embedded service plan should not repeat identity already shown by My Schedule");
    assert.equal(await servicePlanTab.getByRole("button", { name: "Switch to light mode" }).count(), 1,
      "embedded plan should retain its theme control");
    assert.equal(await servicePlanTab.getByRole("button", { name: "Enter fullscreen" }).count(), 1,
      "embedded plan should retain fullscreen control");
    await page.getByRole("tab", { name: "Schedule" }).click();
    assert.equal(await page.getByRole("heading", { name: "Full schedule" }).count(), 0);

    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Save this service as PDF" }).click();
    const selectedPdf = page.getByTitle("Schedule PDF preview");
    await selectedPdf.waitFor();
    const selectedPdfSource = await selectedPdf.getAttribute("src");
    assert.ok(selectedPdfSource?.startsWith("blob:"));
    const selectedPdfText = await page.evaluate(async (source) =>
      new TextDecoder("latin1").decode(await (await fetch(source)).arrayBuffer()), selectedPdfSource);
    assert.ok(selectedPdfText.includes("Sabbath Service"), "selected-service PDF should name December 19");
    assert.equal(selectedPdfText.includes("Fixture Service 2"), false,
      "selected-service PDF should not include the December 21 service");
    const [selectedDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Download" }).click(),
    ]);
    assert.match(selectedDownload.suggestedFilename(), /Sabbath-Service/);
    await page.getByRole("button", { name: "Close modal" }).click();

    await page.getByRole("button", { name: "Next service" }).click();
    await page.getByRole("heading", { name: "Fixture Service 2" }).waitFor();
    assert.ok(await page.getByRole("tabpanel", { name: "Schedule" }).getByText("Teammate 2", { exact: true }).count());
    assert.equal(await page.getByRole("tabpanel", { name: "Schedule" }).getByText("Ada December 19", { exact: true }).count(), 0,
      "next-service navigation should replace the selected roster");
    await page.getByRole("button", { name: "Previous service" }).click();
    await serviceHeading.waitFor();

    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "View full schedule" }).click();
    const fullScheduleTab = page.getByRole("tabpanel", { name: "Schedule" });
    await fullScheduleTab.getByRole("heading", { name: "Full schedule" }).waitFor();
    assert.ok(await fullScheduleTab.getByText("Ada December 19", { exact: true }).count());
    assert.ok(await fullScheduleTab.getByText("Teammate 2", { exact: true }).count());
    const layoutOptions = page.getByRole("group", { name: "Schedule layout" });
    assert.ok(await layoutOptions.getByRole("button", { name: "By date" }).count());
    assert.ok(await layoutOptions.getByRole("button", { name: "By position" }).count());
    await layoutOptions.getByRole("button", { name: "By position" }).click();
    assert.ok(await fullScheduleTab.getByRole("table").count());
    await layoutOptions.getByRole("button", { name: "Grid" }).click();
    assert.ok(await fullScheduleTab.getByRole("table").count());

    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Save full schedule as PDF" }).click();
    const fullPdf = page.getByTitle("Schedule PDF preview");
    await fullPdf.waitFor();
    const fullPdfSource = await fullPdf.getAttribute("src");
    assert.ok(fullPdfSource?.startsWith("blob:"));
    const fullPdfText = await page.evaluate(async (source) =>
      new TextDecoder("latin1").decode(await (await fetch(source)).arrayBuffer()), fullPdfSource);
    assert.ok(fullPdfText.includes("Sabbath Service") && fullPdfText.includes("Fixture Service 2"),
      "full-schedule PDF should include both selected and next services");
    await page.getByRole("button", { name: "Close modal" }).click();
    await page.getByRole("button", { name: "Return to this service" }).click();
    assert.equal(await page.getByRole("heading", { name: "Full schedule" }).count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true,
      `service detail should not overflow horizontally at ${viewport.width}px`);

    await page.screenshot({
      path: resolve(tmpdir(), `worshipsync-my-schedule-${viewport.width}.png`),
      fullPage: viewport.width >= 1024,
    });
    assert.deepEqual(errors, [], `browser should be error-free at ${viewport.width}px`);
    const summaryResponse = scheduleResponses.find((item) => item.summary);
    const rosterResponse = scheduleResponses.find((item) => item.detail === "roster");
    const planResponse = scheduleResponses.find((item) => item.detail === "plan");
    assert.ok(summaryResponse && rosterResponse && planResponse,
      "list, targeted roster, and targeted plan requests should be measured");
    browserMeasurements.push({
      width: viewport.width,
      usableCardsMs: Math.round(usableCardsMs),
      rosterReadyMs: Math.round(rosterReadyMs),
      planReadyMs: Math.round(planReadyMs),
      summaryBytes: summaryResponse.bytes,
      rosterBytes: rosterResponse.bytes,
      planBytes: planResponse.bytes,
    });
    console.log(`PASS My Schedule cards at ${viewport.width}x${viewport.height}: ${actualColumns} columns`);
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
for (const key of ["usableCardsMs", "rosterReadyMs", "planReadyMs", "summaryBytes", "rosterBytes", "planBytes"]) {
  const values = browserMeasurements.map((item) => item[key]).sort((left, right) => left - right);
  const median = values.length % 2
    ? values[Math.floor(values.length / 2)]
    : Math.round((values[values.length / 2 - 1] + values[values.length / 2]) / 2);
  console.log(`MEASURE ${key}: median ${median}, range ${values[0]}-${values.at(-1)} (${values.length} viewports)`);
}
