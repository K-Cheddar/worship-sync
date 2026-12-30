import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";
import react from "@vitejs/plugin-react";

const require = createRequire(new URL("../../package.json", import.meta.url));
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const outputDirectory = await mkdtemp(join(tmpdir(), "worshipsync-bible-version-"));
const screenshotDirectory = process.env.WORSHIPSYNC_BIBLE_VERSION_SCREENSHOT_DIR ||
  resolve(root, ".artifacts/default-bible-version");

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
      outDir: outputDirectory,
      emptyOutDir: true,
      rollupOptions: { input: resolve(root, "e2e/default-bible-version-fixture.html") },
    },
  });
  server = await preview({
    configFile: false,
    root,
    build: { outDir: outputDirectory },
    preview: { host: "127.0.0.1", port: 3118, strictPort: true },
  });
  browser = await chromium.launch({ headless: true });
  await mkdir(screenshotDirectory, { recursive: true });

  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error("[bible version screenshot] browser error:", error.message));
  await page.route("**/api/churches/default-bible-version-screenshot-church/default-bible-version", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, defaultBibleVersion: "nlt" }),
    }),
  );

  const fixtureUrl = "http://127.0.0.1:3118/e2e/default-bible-version-fixture.html";
  const goToSurface = async (surface, width, height) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${fixtureUrl}?surface=${surface}`);
    await page.getByRole("heading", { name: surface === "bible" ? "Bible controller" : "Service plan" }).waitFor();
    if (surface !== "scripture") {
      await page.getByRole("button", { name: "Set default Bible version" }).first().waitFor();
    }
  };
  const assertFits = async (width) => {
    const dimensions = await page.evaluate(() => ({
      viewport: window.innerWidth,
      scroll: document.documentElement.scrollWidth,
    }));
    assert.ok(dimensions.scroll <= width, `page overflowed ${width}px: ${JSON.stringify(dimensions)}`);
  };

  await goToSurface("bible", 1440, 1000);
  await assertFits(1440);
  await page.screenshot({ path: join(screenshotDirectory, "bible-controller-desktop.png"), animations: "disabled" });
  await page.getByRole("button", { name: "Set default Bible version" }).click();
  await page.getByRole("heading", { name: "Default Bible version" }).waitFor();
  assert.equal(
    await page.getByText("Choose the default Bible version for your church.").evaluate((element) => getComputedStyle(element).textAlign),
    "left",
  );
  await page.screenshot({ path: join(screenshotDirectory, "default-dialog-desktop.png"), animations: "disabled" });

  await goToSurface("scripture", 1440, 1000);
  await page.getByRole("button", { name: /Add scripture/i }).click();
  await page.getByLabel("Scripture reference").waitFor();
  await page.getByRole("button", { name: "Set default Bible version" }).waitFor();
  await assertFits(1440);
  await page.screenshot({ path: join(screenshotDirectory, "scripture-picker-desktop.png"), animations: "disabled" });

  await goToSurface("inline", 768, 1024);
  await assertFits(768);
  const inlineAttachBounds = await page.getByRole("button", { name: "Attach scripture" }).boundingBox();
  const inlineLayout = await page.evaluate(() => {
    const describe = (element) => {
      if (!element) return null;
      const bounds = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
        display: style.display, heightStyle: style.height, minHeight: style.minHeight,
        overflow: style.overflow, flex: style.flex };
    };
    return {
      section: describe(document.querySelector("main section")),
      content: describe(document.querySelector("[data-slot='popover-content']")),
      grid: describe(document.querySelector("[aria-label='Browse scripture passage']")),
    };
  });
  assert.ok(inlineAttachBounds && inlineAttachBounds.y >= 0 && inlineAttachBounds.y + inlineAttachBounds.height <= 1024,
    `inline attach action clipped at tablet width: ${JSON.stringify({ inlineAttachBounds, inlineLayout })}`);
  await page.screenshot({ path: join(screenshotDirectory, "scripture-picker-tablet-inline.png"), animations: "disabled" });

  for (const [width, height, filename] of [
    [390, 844, "scripture-picker-mobile.png"],
    [320, 700, "scripture-picker-narrow-mobile.png"],
  ]) {
    await goToSurface("scripture", width, height);
    await page.getByRole("button", { name: /Add scripture/i }).click();
    await page.getByLabel("Scripture reference").waitFor();
    await assertFits(width);
    const pickerBounds = await page.getByRole("button", { name: "Set default Bible version" }).boundingBox();
    assert.ok(pickerBounds && pickerBounds.x >= 0 && pickerBounds.x + pickerBounds.width <= width,
      `settings button clipped at ${width}px: ${JSON.stringify(pickerBounds)}`);
    const popoverBounds = await page.getByRole("dialog").first().boundingBox();
    assert.ok(popoverBounds && popoverBounds.y >= 0 && popoverBounds.y + popoverBounds.height <= height,
      `scripture picker clipped vertically at ${width}px: ${JSON.stringify(popoverBounds)}`);
    const attachBounds = await page.getByRole("button", { name: "Attach scripture" }).boundingBox();
    assert.ok(attachBounds && attachBounds.y >= 0 && attachBounds.y + attachBounds.height <= height,
      `attach action clipped at ${width}px: ${JSON.stringify(attachBounds)}`);
    await page.screenshot({ path: join(screenshotDirectory, filename), animations: "disabled" });
    if (width === 320) {
      await page.getByRole("button", { name: "Set default Bible version" }).click();
      await page.getByRole("heading", { name: "Default Bible version" }).waitFor();
      await assertFits(width);
      const saveBounds = await page.getByRole("button", { name: "Save default" }).boundingBox();
      const cancelBounds = await page.getByRole("button", { name: "Cancel" }).boundingBox();
      assert.ok(saveBounds && cancelBounds &&
        Math.abs(saveBounds.y - cancelBounds.y) < 2 && saveBounds.x > cancelBounds.x,
      `mobile dialog actions are not side by side and centered: ${JSON.stringify({ saveBounds, cancelBounds })}`);
      const mobileContentAlignment = await page.getByText("Choose the default Bible version for your church.")
        .evaluate((element) => getComputedStyle(element).textAlign);
      assert.equal(mobileContentAlignment, "center");
      await page.screenshot({ path: join(screenshotDirectory, "default-dialog-narrow-mobile.png"), animations: "disabled" });
    }
  }

  console.log(`Saved default Bible version screenshots to ${screenshotDirectory}`);
} finally {
  await browser?.close();
  await server?.httpServer?.close();
  await rm(outputDirectory, { recursive: true, force: true });
}
