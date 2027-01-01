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
  await summary.waitFor();
  assert.match((await summary.innerText()).replace(/\s/g, ""), /4\/7/);
  assert.match(await summary.innerText(), /3\s*Positions open/);
  assert.match(await summary.innerText(), /2\s*unassigned/);
  assert.match(await summary.innerText(), /1\s*declined/);
  assert.match(await summary.innerText(), /2\s*awaiting response/);
  assert.match(await summary.innerText(), /2\s*accepted/);
  assert.equal(await filterTrigger.innerText(), "Filter: All assignments");

  const desktopFilterBounds = await filterTrigger.boundingBox();
  assert.ok(desktopFilterBounds && desktopFilterBounds.height <= 36, "the desktop filter control remains compact");
  await page.screenshot({
    path: resolve(screenshotDirectory, "phase-4b-workspace-all-1280.png"),
    clip: { x: 0, y: 0, width: 1280, height: 420 },
  });

  const measureGrid = async () => page.evaluate(() => {
    const scroll = document.querySelector("[data-testid='schedule-grid-scroll']");
    const table = document.querySelector("[data-testid='standard-grid'], [data-testid='transposed-grid']");
    const controls = document.querySelector("[aria-label='Team schedule controls']");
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

  await page.getByRole("button", { name: "Show 3 open positions" }).click();
  assert.equal(await filterTrigger.innerText(), "Filter: Open positions");
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 3);
  assert.equal(await page.locator("td[data-assignment-filter-match='true'] [data-cell-key='occ-1|lighting::0']").count(), 1,
    "an enabled occurrence-added unassigned slot participates in Open positions");
  await page.screenshot({
    path: resolve(screenshotDirectory, "phase-4b-workspace-open-1280.png"),
    clip: { x: 0, y: 0, width: 1280, height: 420 },
  });

  await page.locator("[data-cell-key='occ-1|slides::0']").click();
  const assignmentDialog = page.getByRole("dialog", { name: "Edit schedule assignment" });
  await assignmentDialog.waitFor();
  await assignmentDialog.getByRole("button", { name: "Assign Jordan Lee" }).click();
  assert.match((await summary.innerText()).replace(/\s/g, ""), /5\/7/);
  assert.match(await summary.innerText(), /2\s*Positions open/);
  assert.equal(await filterTrigger.innerText(), "Filter: Open positions");
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 2,
    "filling an unassigned slot removes it from the active filter without a reload");

  await page.evaluate(() => window.scheduleFilterFixture?.remoteDecline());
  await summary.getByRole("button", { name: "Show 3 open positions" }).waitFor();
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 3,
    "a remote decline appears in Open positions immediately");
  assert.match(await summary.innerText(), /2\s*declined/);

  await page.evaluate(() => window.scheduleFilterFixture?.remoteAccept());
  await summary.getByRole("button", { name: "Show 2 open positions" }).waitFor();
  assert.match(await summary.innerText(), /3\s*accepted/);
  assert.match(await summary.innerText(), /1\s*declined/);

  await page.locator("[data-cell-key='occ-2|slides::0']").click();
  const removeDialog = page.getByRole("dialog", { name: "Edit schedule assignment" });
  await removeDialog.getByRole("button", { name: "Remove assignment" }).click();
  assert.match((await summary.innerText()).replace(/\s/g, ""), /4\/7/);
  assert.match(await summary.innerText(), /3\s*Positions open/);

  const chooseLayout = async (label) => {
    await page.getByRole("button", { name: "More schedule actions" }).click();
    await page.getByRole("menuitem", { name: "Layout" }).hover();
    await page.getByRole("menuitem", { name: label, exact: true }).click();
    await page.keyboard.press("Escape");
  };
  await chooseLayout("By position");
  assert.ok(await page.getByTestId("transposed-grid").isVisible());
  assert.equal(await filterTrigger.innerText(), "Filter: Open positions", "layout changes keep the current filter");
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
    "the board omits services without matching assignments and keeps service context for matches");
  assert.equal(await page.locator("[data-assignment-filter-match='true']").count(), 3);

  await page.evaluate(() => window.scheduleFilterFixture?.fillRequired());
  await page.waitForFunction(() => document.querySelector("[aria-label='Schedule staffing summary']")?.textContent?.includes("7 / 7"));
  await page.getByRole("status").filter({ hasText: "No assignments match this filter" }).waitFor();
  assert.equal(await page.getByTestId("schedule-board-card").count(), 0);

  await filterTrigger.click();
  await page.getByRole("menuitem", { name: /All assignments/ }).click();
  assert.equal(await filterTrigger.innerText(), "Filter: All assignments");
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
  await page.waitForFunction(() => document.querySelector("[aria-label='Assignment filter: Open positions']"));
  assert.equal(await filterTrigger.innerText(), "Filter: Open positions", "the status menu is keyboard operable");

  await filterTrigger.click();
  await page.getByRole("menuitem", { name: /Unassigned/ }).click();
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 2,
    "status filters and summary counts include enabled occurrence-added slots");
  assert.equal(await page.locator("td[data-assignment-filter-match='true'] [data-cell-key='occ-1|lighting::0']").count(), 1,
    "an enabled additional unassigned slot matches Unassigned");
  assert.match(await summary.innerText(), /2\s*unassigned/);

  await filterTrigger.click();
  await page.getByRole("menuitem", { name: /Declined/ }).click();
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 1);
  await page.locator("[data-cell-key='occ-1|vocal::0']").click();
  const replaceDialog = page.getByRole("dialog", { name: "Edit schedule assignment" });
  await replaceDialog.waitFor();
  assert.match(await replaceDialog.innerText(), /Riley Shah/, "the declined volunteer remains assigned until replacement");
  await replaceDialog.getByRole("button", { name: "Assign Jordan Lee" }).click();
  assert.match(await summary.innerText(), /0\s*declined/);
  assert.match(await summary.innerText(), /3\s*awaiting response/);
  await page.getByRole("status").filter({ hasText: "No assignments match this filter" }).waitFor();
  await page.evaluate(() => window.scheduleFilterFixture?.reset());
  await page.waitForFunction(() => document.querySelector("[aria-label='Assignment filter: All assignments']"));
  await page.getByRole("button", { name: "Show 2 awaiting response" }).click();
  assert.equal(await filterTrigger.innerText(), "Filter: Awaiting response");
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 2);
  await page.getByRole("button", { name: "Show 2 accepted" }).click();
  assert.equal(await filterTrigger.innerText(), "Filter: Accepted");
  assert.equal(await page.locator("td[data-assignment-filter-match='true']").count(), 2);

  await page.evaluate(() => window.scheduleFilterFixture?.setEditable(false));
  await page.waitForFunction(() => Boolean(document.querySelector("[data-cell-key='occ-1|audio::0']:disabled")));
  assert.equal(await filterTrigger.innerText(), "Filter: Accepted", "read-only assignment cells keep status filtering available");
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
  assert.equal(await page.getByTestId("schedule-board-card").count(), 1);
  assert.equal(await page.locator("[data-assignment-filter-match='true']").count(), 3);
  await page.screenshot({
    path: resolve(screenshotDirectory, "phase-4b-service-board-open-390.png"),
    clip: { x: 0, y: 0, width: 390, height: 405 },
  });

  await page.evaluate(() => window.scheduleFilterFixture?.switchContext("fixture:team:next-period:virtual"));
  await page.waitForFunction(() => document.querySelector("[aria-label='Assignment filter: All assignments']"));
  await page.evaluate(() => window.scheduleFilterFixture?.setEditable(false));
  assert.deepEqual(errors, [], `fixture browser errors: ${errors.join("; ")}`);

  console.log("PASS scheduling workspace fixture: staffing summaries, filters, grid/transposed/board layouts, live responses, assignment edits, schedule-context resets, read-only cells, keyboard navigation, and 390/768/1280px overflow checks");
  console.log(JSON.stringify({ screenshots: screenshotDirectory, tabletMetrics, mobileMetrics }, null, 2));
} finally {
  await browser?.close();
  await server?.close();
  await rm(buildDirectory, { recursive: true, force: true });
}
