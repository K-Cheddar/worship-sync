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
const buildDirectory = await mkdtemp(join(tmpdir(), "worshipsync-schedule-staffing-"));
const screenshotDirectory = resolve(root, "../docs/images");
await mkdir(screenshotDirectory, { recursive: true });

const viteOptions = {
  configFile: false,
  root,
  logLevel: "error",
  plugins: [
    {
      name: "schedule-staffing-browser-context",
      enforce: "pre",
      load(id) {
        if (id.replaceAll("\\", "/").endsWith("/context/controllerInfo.tsx")) {
          return "import { createContext } from 'react'; export const ControllerInfoContext = createContext({});";
        }
        return null;
      },
    },
    react(),
  ],
  resolve: { alias: { "@": resolve(root, "src") } },
  build: {
    outDir: join(buildDirectory, "dist"),
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(root, "e2e/schedule-staffing-filters-fixture.html"),
    },
  },
};

let server;
let browser;
try {
  await build(viteOptions);
  server = await preview({
    ...viteOptions,
    preview: { host: "127.0.0.1", port: 3141, strictPort: true },
  });
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://127.0.0.1:3141/e2e/schedule-staffing-filters-fixture.html");

  const summary = page.getByRole("status", { name: "Schedule staffing summary" });
  const filterTrigger = page.getByRole("button", { name: /Assignment filter:/ });
  const expectFilter = async (label) => {
    assert.equal(await filterTrigger.getAttribute("aria-label"), `Assignment filter: ${label}`);
  };
  const expectSummary = async (filled, required, open, unassigned, declined) => {
    await page.waitForFunction(({ filled: expectedFilled, required: expectedRequired }) =>
      document.querySelector("[aria-label='Schedule staffing summary']")?.textContent?.includes(`${expectedFilled} / ${expectedRequired}`),
    { filled, required });
    const text = await summary.innerText();
    assert.match(text.replace(/\s/g, ""), new RegExp(`${filled}/${required}`));
    assert.match(text, new RegExp(`${open}\\s*Positions? open`));
    assert.match(text, new RegExp(`${unassigned}\\s*unassigned`));
    assert.match(text, new RegExp(`${declined}\\s*declined`));
  };

  await summary.waitFor();
  await expectSummary(4, 7, 3, 2, 1);
  assert.match(await summary.innerText(), /2\s*awaiting response/);
  assert.match(await summary.innerText(), /2\s*accepted/);
  await expectFilter("All assignments");

  const desktopFilterBounds = await filterTrigger.boundingBox();
  assert.ok(desktopFilterBounds && desktopFilterBounds.height <= 36, "the desktop filter control remains compact");
  await page.screenshot({
    path: resolve(screenshotDirectory, "phase-4b-workspace-all-1280.png"),
    clip: { x: 0, y: 0, width: 1280, height: 420 },
  });

  const measureGrid = async () => page.evaluate(() => {
    const scroll = document.querySelector("[data-testid='schedule-grid-scroll']");
    const table = document.querySelector("[data-testid='standard-grid'], [data-testid='transposed-grid']");
    const controls = document.querySelector("[aria-label='Schedule actions']");
    return {
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      scrollClientWidth: scroll?.clientWidth ?? -1,
      scrollWidth: scroll?.scrollWidth ?? -1,
      tableWidth: table?.scrollWidth ?? -1,
      controlsWidth: controls?.clientWidth ?? -1,
      controlsScrollWidth: controls?.scrollWidth ?? -1,
    };
  });

  await summary.getByRole("button", { name: "Show 3 open positions" }).click();
  await expectFilter("Open positions");
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 3);
  assert.equal(await page.locator("td[aria-label='Lighting not needed for this service']").count(), 1,
    "a position available to add stays outside staffing until enabled for the occurrence");
  await page.screenshot({
    path: resolve(screenshotDirectory, "phase-4b-workspace-open-1280.png"),
    clip: { x: 0, y: 0, width: 1280, height: 420 },
  });

  await page.getByRole("button", { name: "Add position" }).click();
  await page.getByRole("menuitem", { name: "Add Lighting to Dec 6" }).click();
  await expectSummary(4, 8, 4, 3, 1);
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 4,
    "adding an unassigned occurrence position immediately increases Open positions and Unassigned");
  await summary.getByRole("button", { name: "Show 3 unassigned" }).click();
  await expectFilter("Unassigned");
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 3);
  await page.locator("[data-cell-key='occ-1|lighting::0']").click();
  const additionalAssignmentDialog = page.getByRole("dialog", { name: "Edit schedule assignment" });
  await additionalAssignmentDialog.getByRole("button", { name: "Assign Jordan Lee" }).click();
  await expectSummary(5, 8, 3, 2, 1);
  assert.match(await summary.innerText(), /3\s*awaiting response/);
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 2,
    "assigning the additional position moves it out of Unassigned without a reload");
  const assignedAdditionalCell = page.locator("td").filter({
    has: page.locator("[data-cell-key='occ-1|lighting::0']"),
  });
  expectFilter("Unassigned");
  await assignedAdditionalCell.locator("[data-cell-key='occ-1|lighting::0']").click();
  await page.getByRole("dialog", { name: "Edit schedule assignment" }).waitFor();
  assert.match(await page.getByRole("dialog", { name: "Edit schedule assignment" }).innerText(), /Jordan Lee/,
    "editing remains available when the current filter dims a nonmatching assignment");
  await page.getByRole("dialog", { name: "Edit schedule assignment" }).getByRole("button", { name: "Close" }).click();

  await page.evaluate(() => window.scheduleFilterFixture?.remoteAdditionalDecline());
  await expectSummary(4, 8, 4, 2, 2);
  await summary.getByRole("button", { name: "Show 2 declined" }).click();
  await expectFilter("Declined");
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 2,
    "a declined additional position is open and matches Declined");
  await page.locator("[data-cell-key='occ-1|lighting::0']").click();
  await page.getByRole("dialog", { name: "Edit schedule assignment" }).getByRole("button", { name: "Assign Jordan Lee" }).click();
  await expectSummary(5, 8, 3, 2, 1);
  await page.evaluate(() => window.scheduleFilterFixture?.remoteAdditionalAccept());
  await expectSummary(5, 8, 3, 2, 1);
  assert.match(await summary.innerText(), /3\s*accepted/);
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 1,
    "accepting the additional position moves it out of Declined");

  await page.evaluate(() => window.scheduleFilterFixture?.remoteDecline());
  await expectSummary(4, 8, 4, 2, 2);
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 2,
    "a remote response update changes the active filter immediately");
  await page.evaluate(() => window.scheduleFilterFixture?.remoteAccept());
  await expectSummary(5, 8, 3, 2, 1);
  assert.match(await summary.innerText(), /4\s*accepted/);

  const addedCell = page.locator("td").filter({ has: page.locator("[data-cell-key='occ-1|lighting::0']") });
  await addedCell.getByRole("button", { name: "Remove Lighting from this date" }).click();
  await expectSummary(4, 7, 3, 2, 1);
  assert.equal(await page.getByRole("cell", { name: "Lighting not needed for this service" }).count(), 1);
  assert.equal(await page.locator("[data-cell-key='occ-1|lighting::0']").count(), 0,
    "removing the occurrence-added position restores the prior target and clears its assignment");

  const chooseLayout = async (label) => {
    await page.getByRole("button", { name: "More schedule actions" }).click();
    await page.getByRole("menuitem", { name: "Layout" }).hover();
    await page.getByRole("menuitem", { name: label, exact: true }).click();
    await page.keyboard.press("Escape");
  };
  await summary.getByRole("button", { name: "Show 3 open positions" }).click();
  await chooseLayout("By position");
  assert.ok(await page.getByTestId("transposed-grid").isVisible());
  await expectFilter("Open positions");
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 3);
  const tablet = { width: 768, height: 900 };
  await page.setViewportSize(tablet);
  const tabletMetrics = await measureGrid();
  assert.ok(tabletMetrics.documentWidth <= tablet.width, "tablet page has no horizontal overflow");
  await page.screenshot({
    path: resolve(screenshotDirectory, "phase-4b-transposed-open-768.png"),
    clip: { x: 0, y: 0, width: 768, height: 280 },
  });

  await chooseLayout("Cards");
  assert.equal(await page.getByTestId("schedule-board-card").count(), 2,
    "the board keeps service cards that contain matching assignments");
  assert.equal(await page.locator("[data-assignment-filter-match='true']").count(), 3);
  await page.evaluate(() => window.scheduleFilterFixture?.fillRequired());
  await page.waitForFunction(() => document.querySelector("[aria-label='Schedule staffing summary']")?.textContent?.includes("7 / 7"));
  await page.getByRole("status").filter({ hasText: "No assignments match this filter" }).waitFor();
  assert.equal(await page.getByTestId("schedule-board-card").count(), 0);

  await filterTrigger.click();
  await page.getByRole("menuitem", { name: /All assignments/ }).click();
  await expectFilter("All assignments");
  assert.equal(await page.getByTestId("schedule-board-card").count(), 2);

  await page.evaluate(() => window.scheduleFilterFixture?.reset());
  await page.waitForFunction(() => document.querySelector("[aria-label='Schedule staffing summary']")?.textContent?.includes("4 / 7"));
  await chooseLayout("Grid");

  await filterTrigger.focus();
  await filterTrigger.press("Enter");
  const allAssignmentsItem = page.getByRole("menuitem", { name: /All assignments/ });
  await allAssignmentsItem.waitFor();
  assert.ok(await allAssignmentsItem.evaluate((item) => item === document.activeElement),
    "opening the status menu by keyboard focuses its first option");
  await allAssignmentsItem.press("ArrowDown");
  const openPositionsItem = page.getByRole("menuitem", { name: /Open positions/ });
  await page.waitForFunction(() => document.activeElement?.textContent?.includes("Open positions"));
  assert.ok(await openPositionsItem.evaluate((item) => item === document.activeElement),
    "arrow navigation focuses Open positions");
  await page.keyboard.press("Enter");
  await expectFilter("Open positions");

  await filterTrigger.click();
  await page.getByRole("menuitem", { name: /Unassigned/ }).click();
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 2,
    "unassigned filters match the summary and enabled staffing slots");
  assert.equal(await page.locator("td[aria-label='Lighting not needed for this service']").count(), 1,
    "a position available to add remains outside staffing-status filters");
  await expectSummary(4, 7, 3, 2, 1);

  await filterTrigger.click();
  await page.getByRole("menuitem", { name: /Declined/ }).click();
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 1);
  await page.locator("[data-cell-key='occ-1|vocal::0']").click();
  const replaceDialog = page.getByRole("dialog", { name: "Edit schedule assignment" });
  await replaceDialog.waitFor();
  assert.match(await replaceDialog.innerText(), /Riley Shah/, "the declined volunteer remains assigned until replacement");
  await replaceDialog.getByRole("button", { name: "Assign Jordan Lee" }).click();
  await expectSummary(5, 7, 2, 2, 0);
  await page.getByRole("status").filter({ hasText: "No assignments match this filter" }).waitFor();

  await page.evaluate(() => window.scheduleFilterFixture?.reset());
  await page.waitForFunction(() => document.querySelector("[aria-label='Assignment filter: All assignments']"));
  await page.getByRole("button", { name: "Show 2 awaiting response" }).click();
  await expectFilter("Awaiting response");
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 2);
  await page.getByRole("button", { name: "Show 2 accepted" }).click();
  await expectFilter("Accepted");
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 2);

  await page.evaluate(() => window.scheduleFilterFixture?.setEditable(false));
  await page.waitForFunction(() => Boolean(document.querySelector("[data-cell-key='occ-1|audio::0']:disabled")));
  await expectFilter("Accepted");
  await page.evaluate(() => window.scheduleFilterFixture?.setEditable(true));

  await page.evaluate(() => window.scheduleFilterFixture?.switchContext("fixture:team:January:saved"));
  await page.waitForFunction(() => document.querySelector("[aria-label='Assignment filter: All assignments']"));
  await page.evaluate(() => window.scheduleFilterFixture?.switchContext("fixture:team:January:alternate-schedule"));
  await page.waitForFunction(() => document.querySelector("[aria-label='Assignment filter: All assignments']"));

  await page.evaluate(() => window.scheduleFilterFixture?.reset());
  await page.waitForFunction(() => document.querySelector("[aria-label='Schedule staffing summary']")?.textContent?.includes("4 / 7"));
  await page.getByRole("button", { name: "Show 3 open positions" }).click();
  await chooseLayout("Cards");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(50);
  await page.mouse.click(380, 180);
  await page.mouse.move(2, 2);
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
  await page.waitForTimeout(500);
  assert.equal(await page.locator("[role='menu']:visible").count(), 0, "the layout menu is closed before mobile capture");
  const mobileMetrics = await page.evaluate(() => {
    const board = document.querySelector("[data-testid='schedule-board-scroll']");
    const workspace = document.querySelector("[aria-label='Schedule staffing workspace']");
    const filter = document.querySelector("[aria-label='Assignment filter: Open positions']");
    const filterRect = filter?.getBoundingClientRect();
    return {
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      boardClientWidth: board?.clientWidth ?? -1,
      boardScrollWidth: board?.scrollWidth ?? -1,
      workspaceHeight: workspace?.getBoundingClientRect().height ?? -1,
      filter: { x: filterRect?.x ?? -1, right: filterRect?.right ?? -1, height: filterRect?.height ?? -1 },
    };
  });
  assert.ok(mobileMetrics.documentWidth <= 390, "mobile page has no horizontal overflow");
  assert.ok(mobileMetrics.filter.x >= 0 && mobileMetrics.filter.right <= 390, "filter stays within the mobile viewport");
  assert.ok(mobileMetrics.filter.height >= 44, "mobile filter keeps a touch-sized target");
  assert.equal(await page.getByTestId("schedule-board-card").count(), 2);
  assert.equal(await page.locator("[data-assignment-filter-match='true']").count(), 3);
  await page.screenshot({
    path: resolve(screenshotDirectory, "phase-4b-service-board-open-390.png"),
    clip: { x: 0, y: 0, width: 390, height: 405 },
  });

  await page.evaluate(() => window.scheduleFilterFixture?.switchContext("fixture:team:next-period:virtual"));
  await page.waitForFunction(() => document.querySelector("[aria-label='Assignment filter: All assignments']"));
  await page.evaluate(() => window.scheduleFilterFixture?.setEditable(false));
  assert.deepEqual(errors, [], `fixture browser errors: ${errors.join("; ")}`);

  console.log("PASS schedule staffing fixture: corrected additional-position totals and filters, response updates, assignment editing, service board, context resets, and 390/768/1280px layouts");
  console.log(JSON.stringify({ screenshots: screenshotDirectory, tabletMetrics, mobileMetrics }, null, 2));
} finally {
  await browser?.close();
  await server?.close();
  await rm(buildDirectory, { recursive: true, force: true });
}
