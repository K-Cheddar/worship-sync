import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { build, preview } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const root = process.cwd();
const outDir = resolve(root, "node_modules/.cache/current-service-viewer-layout-build");
const viteOptions = {
  configFile: false,
  root,
  plugins: [react()],
  resolve: { alias: { "@": resolve(root, "src") } },
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: { input: resolve(root, "e2e/current-service-viewer-layout-fixture.html") },
  },
};

await build(viteOptions);
const server = await preview({
  ...viteOptions,
  preview: { host: "127.0.0.1", port: 3119, strictPort: true },
});
const browser = await chromium.launch({ headless: true });
const screenshotDirectory = resolve(root, "../artifacts/current-service-viewer-layout");
mkdirSync(screenshotDirectory, { recursive: true });

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("http://127.0.0.1:3119/e2e/current-service-viewer-layout-fixture.html");
  await page.getByRole("heading", { name: "Sunday Morning Service" }).waitFor();
  assert.ok(await page.locator("main.bg-neutral-950").count(), "dark theme is the default render");

  const setRoute = async (path) => {
    await page.evaluate((nextPath) => window.setCurrentViewerLayoutRoute?.(nextPath), path);
    await page.getByRole("heading", {
      name: path === "/embedded" ? "Embedded controller parent" : "Sunday Morning Service",
    }).waitFor();
  };
  const sampleLayout = () => page.evaluate(() => {
    const container = document.querySelector('[data-testid="service-public-reading-width"]');
    const firstItem = document.querySelector("ol li");
    const title = firstItem?.querySelector("h3");
    const titleRow = title?.parentElement;
    const leader = titleRow?.querySelector("p");
    const bounds = container?.getBoundingClientRect();
    const times = Array.from(document.querySelectorAll("ol li time"));
    return {
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      maxWidth: container ? getComputedStyle(container).maxWidth : "missing",
      readingWidth: bounds?.width ?? 0,
      centered: bounds ? Math.abs(bounds.left + bounds.width / 2 - window.innerWidth / 2) <= 1 : false,
      titleAndLeaderShareLine: title && leader
        ? Math.abs(title.getBoundingClientRect().top - leader.getBoundingClientRect().top) < 12
        : false,
      timeLeftEdges: times.map((time) => Math.round(time.getBoundingClientRect().left)),
    };
  });

  const screenshots = [
    { width: 390, label: "mobile-390" },
    { width: 1024, label: "tablet-1024" },
    { width: 1440, label: "desktop-1440" },
  ];
  const before = {};
  for (const { width, label } of screenshots) {
    await page.setViewportSize({ width, height: 1000 });
    const measured = await sampleLayout();
    assert.equal(measured.maxWidth, "768px", `baseline public view remains 768px at ${width}px`);
    assert.equal(measured.documentWidth, width, `baseline public view has no horizontal overflow at ${width}px`);
    before[width] = measured;
    await page.screenshot({ path: resolve(screenshotDirectory, `before-${label}.png`), fullPage: true });
  }

  await setRoute("/after");
  const expectedMaxWidths = new Map([
    [375, "768px"],
    [390, "768px"],
    [768, "768px"],
    [1024, "896px"],
    [1280, "1024px"],
    [1440, "1024px"],
    [1920, "1152px"],
    [2560, "1152px"],
  ]);
  const after = {};
  for (const [width, expectedMaxWidth] of expectedMaxWidths) {
    await page.setViewportSize({ width, height: 1000 });
    const measured = await sampleLayout();
    assert.equal(measured.maxWidth, expectedMaxWidth, `responsive viewer max width at ${width}px`);
    assert.equal(measured.documentWidth, width, `responsive viewer has no horizontal overflow at ${width}px`);
    assert.equal(measured.centered, true, `responsive viewer is centered at ${width}px`);
    assert.ok(measured.timeLeftEdges.every((left) => left === measured.timeLeftEdges[0]), `time columns line up at ${width}px`);
    after[width] = measured;
    const screenshot = screenshots.find((entry) => entry.width === width);
    if (screenshot) {
      await page.screenshot({ path: resolve(screenshotDirectory, `after-${screenshot.label}.png`), fullPage: true });
    }
  }
  assert.ok(after[1440].readingWidth > before[1440].readingWidth, "desktop current viewer uses more horizontal space than the public view");
  assert.equal(after[1440].titleAndLeaderShareLine, true, "the typical lesson title and four-person leader line share a desktop row");

  const longTitle = "A Very Long Service Item Title That Should Wrap Naturally Without Pushing the Leader or Notes Beyond the Page Boundary";
  assert.ok(await page.getByRole("heading", { name: longTitle }).count(), "long service title remains in the document");
  assert.ok(await page.getByText("Alex Morgan, Chris O'Connell, Jordan Lee, and Avery Stone").count(), "all leader names remain in the document");
  assert.ok(await page.getByText(/Shared notes: begin with the welcome/).count(), "shared notes remain visible");
  assert.ok(await page.getByText(/Role-specific notes: confirm the opening cue/).count(), "role notes remain visible");
  assert.equal(await page.locator('[aria-label^="Microphone "]').count(), 4, "all four microphone assignments render");
  assert.ok(await page.getByText(/Jordan With an Unusually Long Surname/).count(), "the long microphone holder name remains visible");

  await page.setViewportSize({ width: 1440, height: 1000 });
  const themeToggle = page.getByRole("button", { name: "Switch to light mode" });
  await themeToggle.click();
  assert.ok(await page.locator("main.bg-slate-50").count(), "light theme renders");
  await page.screenshot({ path: resolve(screenshotDirectory, "after-desktop-1440-light.png"), fullPage: true });
  await page.getByRole("button", { name: "Service options" }).click();
  await page.getByRole("menuitem", { name: "Full screen" }).click();
  await page.getByRole("button", { name: "Service options" }).click();
  await page.getByRole("menuitem", { name: "Exit full screen" }).waitFor();
  await page.getByRole("menuitem", { name: "Exit full screen" }).click();
  await page.getByRole("button", { name: "Service options" }).click();
  await page.getByRole("menuitem", { name: "Full screen" }).waitFor();
  await page.keyboard.press("Escape");

  await setRoute("/teams");
  assert.ok(await page.getByRole("complementary", { name: "Equipment assignments" }).count(), "serving-team sidebar renders");
  const teamsLayout = {};
  for (const width of expectedMaxWidths.keys()) {
    await page.setViewportSize({ width, height: 1000 });
    const measured = await sampleLayout();
    assert.equal(measured.maxWidth, "1152px", `serving-team layout retains its existing max width at ${width}px`);
    assert.equal(measured.documentWidth, width, `serving-team layout has no horizontal overflow at ${width}px`);
    assert.equal(measured.centered, true, `serving-team layout is centered at ${width}px`);
    teamsLayout[width] = measured;
  }

  await setRoute("/embedded");
  await page.setViewportSize({ width: 1024, height: 1000 });
  const embeddedLayout = await page.evaluate(() => ({
    documentWidth: document.documentElement.scrollWidth,
    readingWidth: document.querySelector('[data-testid="service-public-reading-width"]')?.getBoundingClientRect().width ?? 0,
    parentWidth: document.querySelector('[data-testid="service-public-reading-width"]')?.parentElement?.parentElement?.getBoundingClientRect().width ?? 0,
  }));
  assert.equal(embeddedLayout.documentWidth, 1024, "embedded controller layout does not overflow its parent viewport");
  assert.ok(embeddedLayout.readingWidth <= 648, `embedded view respects its parent content width: ${JSON.stringify(embeddedLayout)}`);

  assert.deepEqual(pageErrors, [], "layout fixture has no browser errors");
  console.log(JSON.stringify({ before, after, teamsLayout, embeddedLayout, screenshots: screenshotDirectory }, null, 2));
} finally {
  await browser.close();
  await server.httpServer.close();
}
