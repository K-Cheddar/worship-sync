import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { build, preview } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const root = process.cwd();
const fixturePath = resolve(root, "e2e/my-schedule-detail-fixture.html");
const outDir = resolve(root, "node_modules/.cache/my-schedule-detail");
const screenshotDir = resolve(root, "e2e/visual-review/my-schedule-detail");
await mkdir(screenshotDir, { recursive: true });
const viteOptions = {
  configFile: false,
  root,
  plugins: [react()],
  resolve: { alias: { "@": resolve(root, "src") } },
  build: { outDir, emptyOutDir: true, rollupOptions: { input: fixturePath } },
};

await build(viteOptions);
const server = await preview({ ...viteOptions, preview: { host: "127.0.0.1", port: 3120, strictPort: true } });
const browser = await chromium.launch({ headless: true });
try {
  const pageErrors = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("http://127.0.0.1:3120/e2e/my-schedule-detail-fixture.html");
  await page.getByRole("button", { name: /Open Sabbath Service/ }).click();
  await page.getByRole("heading", { name: "Your assignment" }).waitFor();
  await page.screenshot({ path: resolve(screenshotDir, "my-schedule-detail-desktop-1440x960.png"), fullPage: true });

  const roster = page.getByRole("region", { name: "Team schedule" });
  await roster.getByRole("button", { name: /Worship Team/ }).click();
  await page.getByRole("textbox", { name: /Search team schedule/i }).fill("John Montgomery");
  await page.getByText("Camera – Stationary 2").waitFor();
  await page.getByRole("textbox", { name: /Search team schedule/i }).clear();

  for (const width of [320, 375, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await page.waitForTimeout(250);
    await page.screenshot({ path: resolve(screenshotDir, `my-schedule-detail-mobile-${width}.png`), fullPage: true });
    const dimensions = await page.evaluate(() => ({ viewport: window.innerWidth, document: document.documentElement.scrollWidth }));
    assert.equal(dimensions.document, dimensions.viewport, `${width}px layout must not scroll horizontally: ${JSON.stringify(dimensions)}`);
    const buttons = await page.getByRole("button", { name: /Accept Text Master|Decline Text Master/ }).evaluateAll((items) => items.map((item) => ({ height: item.getBoundingClientRect().height, minHeight: getComputedStyle(item).minHeight, className: item.className })));
    assert(buttons.length === 2 && buttons.every(({ height }) => height >= 44), `${width}px assignment actions should have mobile touch targets; got ${JSON.stringify(buttons)}; environment ${JSON.stringify(await page.evaluate(() => ({ innerWidth: window.innerWidth, rootFontSize: getComputedStyle(document.documentElement).fontSize, zoom: getComputedStyle(document.documentElement).zoom, maxMd: matchMedia("(max-width: 48rem)").matches })))}`);
  }

  await page.setViewportSize({ width: 1024, height: 900 });
  await page.waitForTimeout(250);
  const narrow = await page.evaluate(() => ({ viewport: window.innerWidth, document: document.documentElement.scrollWidth }));
  assert.equal(narrow.document, narrow.viewport, "narrow desktop layout must not scroll horizontally");
  await page.screenshot({ path: resolve(screenshotDir, "my-schedule-detail-narrow-desktop-1024x900.png"), fullPage: true });
  await page.setViewportSize({ width: 768, height: 900 });
  await page.waitForTimeout(250);
  const tablet = await page.evaluate(() => ({ viewport: window.innerWidth, document: document.documentElement.scrollWidth }));
  assert.equal(tablet.document, tablet.viewport, "tablet layout must not scroll horizontally");
  await page.screenshot({ path: resolve(screenshotDir, "my-schedule-detail-tablet-768x900.png"), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.waitForTimeout(250);
  const columns = await page.locator("section[aria-label='Service information']").evaluate((element) => getComputedStyle(element.parentElement).gridTemplateColumns);
  assert.match(columns, /\s/, "wide desktop should render the two-column assignment/content layout");
  assert.deepEqual(pageErrors, [], "the browser page should have no runtime errors");
  console.log(`My Schedule detail browser review passed. Screenshots: ${screenshotDir}`);
} finally {
  await browser.close();
  await server.close();
}
