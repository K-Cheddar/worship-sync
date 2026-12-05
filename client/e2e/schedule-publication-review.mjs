import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { build, preview } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const root = process.cwd();
const outDir = resolve(root, "node_modules/.cache/schedule-publication-review-build");
const screenshotDirectory = resolve(root, "../test-results/schedule-publication-review");
const viteOptions = {
  configFile: false,
  root,
  plugins: [react()],
  resolve: { alias: { "@": resolve(root, "src") } },
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(root, "e2e/schedule-publication-review-fixture.html"),
    },
  },
};

await mkdir(screenshotDirectory, { recursive: true });
await build(viteOptions);
const server = await preview({
  ...viteOptions,
  preview: { host: "127.0.0.1", port: 3118, strictPort: true },
});
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://127.0.0.1:3118/e2e/schedule-publication-review-fixture.html");
  const trigger = page.getByRole("button", { name: "Review & Publish" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Review before publishing" });
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /Email and text message selected/);
  assert.match(await dialog.innerText(), /Inherited from church defaults|Set for this team/);
  assert.match(await dialog.innerText(), /Automatic texting is unavailable right now|Church texting setup is not ready/);

  const widths = [360, 390, 768, 1024, 1280, 1920];
  const layouts = [];
  for (const width of widths) {
    await page.setViewportSize({ width, height: width <= 390 ? 780 : 900 });
    await dialog.waitFor();
    await page.waitForTimeout(240);
    const measurement = await page.evaluate(() => {
      const dialogElement = document.querySelector("[role='dialog']");
      const content = dialogElement?.querySelector("[data-testid='modal-content']");
      const confirm = Array.from(dialogElement?.querySelectorAll("button") || [])
        .find((button) => /Publish & queue email and text/.test(button.textContent || ""));
      if (!dialogElement || !content || !confirm) return null;
      const dialogRect = dialogElement.getBoundingClientRect();
      const confirmRect = confirm.getBoundingClientRect();
      return {
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        dialog: { x: dialogRect.x, width: dialogRect.width, right: dialogRect.right },
        content: { clientHeight: content.clientHeight, scrollHeight: content.scrollHeight },
        confirm: { x: confirmRect.x, y: confirmRect.y, width: confirmRect.width, height: confirmRect.height, right: confirmRect.right,
          minHeight: getComputedStyle(confirm).minHeight },
      };
    });
    assert.ok(measurement, `publication review content should render at ${width}px`);
    assert.ok(measurement.dialog.x >= 0 && measurement.dialog.right <= width, `dialog should fit horizontally at ${width}px`);
    assert.ok(measurement.confirm.x >= 0 && measurement.confirm.right <= width, `primary action should fit at ${width}px`);
    assert.ok(measurement.confirm.height >= 44, `primary action should have a 44px target at ${width}px`);
    assert.ok(measurement.documentWidth <= width, `document should not overflow horizontally at ${width}px`);
    layouts.push(measurement);
    await page.screenshot({ path: resolve(screenshotDirectory, `publication-review-${width}.png`) });
  }

  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.equal(await trigger.evaluate((button) => button === document.activeElement), true, "closing with Escape should restore focus to the trigger");

  const unpublishTrigger = page.getByRole("button", { name: "Review unpublishing" });
  await unpublishTrigger.click();
  const unpublishDialog = page.getByRole("dialog", { name: "Unpublish schedule?" });
  await unpublishDialog.waitFor();
  await page.waitForTimeout(240);
  assert.match(await unpublishDialog.innerText(), /view-only link will stop working/);
  assert.match(await unpublishDialog.innerText(), /messages already sent can't be recalled/);
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 780 : 900 });
    await unpublishDialog.waitFor();
    await page.waitForTimeout(120);
    const confirm = unpublishDialog.getByRole("button", { name: "Unpublish schedule" });
    const rect = await confirm.boundingBox();
    assert.ok(rect && rect.width > 0 && rect.height >= 44, `unpublish action should have a touch-sized target at ${width}px`);
    await page.screenshot({ path: resolve(screenshotDirectory, `unpublish-review-${width}.png`) });
  }
  await page.keyboard.press("Escape");
  await unpublishDialog.waitFor({ state: "detached" });

  const publishedLinkTrigger = page.getByRole("button", { name: "Review published link" });
  await publishedLinkTrigger.click();
  const publishedLinkDialog = page.getByRole("dialog", { name: "Schedule published" });
  await publishedLinkDialog.waitFor();
  await page.waitForTimeout(240);
  assert.match(await publishedLinkDialog.innerText(), /Queueing doesn't mean a message was accepted or delivered/);
  assert.ok(await publishedLinkDialog.getByRole("button", { name: "Review messages" }).isVisible());
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 780 : 900 });
    await publishedLinkDialog.waitFor();
    await page.waitForTimeout(120);
    await page.screenshot({ path: resolve(screenshotDirectory, `published-link-review-${width}.png`) });
  }
  await page.keyboard.press("Escape");
  await publishedLinkDialog.waitFor({ state: "detached" });

  await page.setViewportSize({ width: 390, height: 780 });
  await page.waitForTimeout(240);
  const banner = page.getByRole("group", { name: "Schedule status banner" });
  await banner.waitFor();
  assert.match(await banner.innerText(), /Published schedule/);
  assert.match(await banner.innerText(), /Notifications are queued, but a channel is unavailable/);
  assert.ok(await banner.getByRole("button", { name: "Review messages" }).isVisible());
  await page.screenshot({ path: resolve(screenshotDirectory, "notification-status-banner-390.png") });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(120);
  await page.screenshot({ path: resolve(screenshotDirectory, "notification-status-banner-1280.png") });
  assert.deepEqual(errors, []);
  console.log("PASS publication review responsive layouts at 360, 390, 768, 1024, 1280, and 1920px; published-link and unpublish reviews plus lifecycle banner rendered; Escape restores focus");
  console.log(JSON.stringify({ screenshots: screenshotDirectory, layouts }, null, 2));
} finally {
  await browser.close();
  await server.close();
}
