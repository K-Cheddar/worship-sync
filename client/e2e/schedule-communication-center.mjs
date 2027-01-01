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
const buildDirectory = await mkdtemp(join(tmpdir(), "worshipsync-schedule-communication-"));
const screenshotDirectory = resolve(root, "../artifacts/schedule-communication-center");
await mkdir(screenshotDirectory, { recursive: true });

let server;
let browser;
try {
  await build({
    configFile: false,
    root,
    logLevel: "error",
    plugins: [react()],
    resolve: { alias: { "@": resolve(root, "src") } },
    build: {
      outDir: join(buildDirectory, "dist"),
      rollupOptions: { input: resolve(root, "e2e/schedule-communication-center-fixture.html") },
    },
  });
  server = await preview({
    configFile: false,
    root,
    build: { outDir: join(buildDirectory, "dist") },
    preview: { host: "127.0.0.1", port: 3140, strictPort: true },
  });
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://127.0.0.1:3140/e2e/schedule-communication-center-fixture.html");
  const trigger = page.getByRole("button", { name: "Open schedule messages" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Schedule messages" });
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /December 2026/);
  assert.match(await dialog.innerText(), /Worship Team/);
  assert.match(await dialog.innerText(), /Responses, accepted schedule contacts, and message delivery have separate statuses/);
  assert.ok(await dialog.getByRole("button", { name: "Open Messages workspace" }).isVisible());
  assert.equal(await page.getByTestId("fixture-actions").innerText(), JSON.stringify({ emailReviewCount: 0, smsReviewCount: 0, historyFetches: [] }));
  await page.waitForTimeout(500);

  const widths = [360, 390, 768, 1024, 1280, 1920];
  const layouts = [];
  for (const width of widths) {
    await page.setViewportSize({ width, height: width <= 390 ? 780 : 900 });
    await page.waitForTimeout(500);
    const measurement = await page.evaluate(() => {
      const panel = document.querySelector("[role='dialog']");
      const content = panel?.querySelector(".overflow-y-auto");
      const search = panel?.querySelector("input[aria-label='Search current volunteers']");
      if (!panel || !content || !search) return null;
      const panelRect = panel.getBoundingClientRect();
      const searchRect = search.getBoundingClientRect();
      return {
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        panel: { x: panelRect.x, width: panelRect.width, right: panelRect.right },
        content: { clientWidth: content.clientWidth, scrollWidth: content.scrollWidth, scrollHeight: content.scrollHeight },
        search: { x: searchRect.x, right: searchRect.right, width: searchRect.width },
      };
    });
    assert.ok(measurement, `schedule communication center should render at ${width}px`);
    assert.ok(measurement.panel.x >= 0 && measurement.panel.right <= width, `drawer should fit horizontally at ${width}px`);
    assert.ok(measurement.search.x >= 0 && measurement.search.right <= width, `search field should fit at ${width}px`);
    assert.ok(measurement.content.scrollWidth <= measurement.content.clientWidth + 1, `drawer content should not overflow at ${width}px`);
    assert.ok(measurement.documentWidth <= width, `page should not overflow horizontally at ${width}px`);
    layouts.push(measurement);
    await page.screenshot({ path: resolve(screenshotDirectory, `schedule-communication-${width}.png`) });
  }

  await dialog.getByRole("button", { name: /Declined any 1/ }).click();
  assert.ok(await dialog.getByRole("button", { name: /Casey Morgan/ }).isVisible());
  assert.equal(await dialog.getByRole("button", { name: /Jordan Lee/ }).count(), 0);
  await dialog.getByRole("button", { name: /All 5/ }).click();
  await dialog.getByRole("button", { name: /Jordan Lee/ }).click();
  await dialog.getByText("Delivered by provider callback").waitFor();
  await dialog.getByText("Delivered by provider callback").scrollIntoViewIfNeeded();
  await page.waitForFunction(() => {
    const output = document.querySelector("[data-testid='fixture-actions']");
    return output?.textContent?.includes("member-jordan");
  });
  const actionsAfterDetails = JSON.parse(await page.getByTestId("fixture-actions").innerText());
  assert.deepEqual(actionsAfterDetails, { emailReviewCount: 0, smsReviewCount: 0, historyFetches: ["member-jordan"] });
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 780 : 900 });
    await page.waitForTimeout(500);
    await dialog.getByText("Delivered by provider callback").scrollIntoViewIfNeeded();
    const expandedLayout = await page.evaluate(() => {
      const panel = document.querySelector("[role='dialog']");
      const content = panel?.querySelector(".overflow-y-auto");
      const rect = panel?.getBoundingClientRect();
      return { width: window.innerWidth, documentWidth: document.documentElement.scrollWidth,
        x: rect?.x ?? -1, right: rect?.right ?? -1,
        contentWidth: content?.clientWidth ?? -1, contentScrollWidth: content?.scrollWidth ?? -1 };
    });
    assert.ok(expandedLayout.x >= 0 && expandedLayout.right <= width, `expanded drawer should fit at ${width}px`);
    assert.ok(expandedLayout.documentWidth <= width && expandedLayout.contentScrollWidth <= expandedLayout.contentWidth + 1,
      `expanded content should not overflow at ${width}px`);
    await page.screenshot({ path: resolve(screenshotDirectory, `schedule-communication-expanded-${width}.png`) });
  }

  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.equal(await trigger.evaluate((button) => button === document.activeElement), true, "Escape should restore focus to the schedule messages trigger");
  assert.deepEqual(errors, []);
  console.log("PASS schedule communication center at 360, 390, 768, 1024, 1280, and 1920px; filters and lazy recipient history work; opening and reading trigger no send actions; Escape restores focus");
  console.log(JSON.stringify({ screenshots: screenshotDirectory, layouts }, null, 2));
} finally {
  await browser?.close();
  await server?.close();
  await rm(buildDirectory, { recursive: true, force: true });
}
