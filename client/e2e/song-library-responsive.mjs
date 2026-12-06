import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { build, preview } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const root = process.cwd();
const outDir = resolve(root, "node_modules/.cache/song-library-responsive-build");
const screenshotDir = resolve(root, "node_modules/.cache/song-library-responsive-screenshots");
const viteOptions = {
  configFile: false,
  root,
  plugins: [react()],
  resolve: { alias: { "@": resolve(root, "src") } },
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: { input: resolve(root, "e2e/song-library-responsive-fixture.html") },
  },
};

await mkdir(screenshotDir, { recursive: true });
await build(viteOptions);
const server = await preview({
  ...viteOptions,
  preview: { host: "127.0.0.1", port: 3116, strictPort: true },
});
const browser = await chromium.launch({ headless: true });

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("http://127.0.0.1:3116/e2e/song-library-responsive-fixture.html");

  const primaryNavigation = page.getByRole("navigation", { name: "Primary navigation" });
  assert.equal(await primaryNavigation.getByRole("link").count(), 5);
  assert.equal(await primaryNavigation.getByRole("link", { name: "Songs", exact: true }).getAttribute("aria-current"), "page");

  const longTitle = "A Long Song Title That Can Wrap Across The Narrow Library Row On A Small Screen";
  const longTitleButton = page.getByRole("button", { name: `View song details for ${longTitle}` });
  await longTitleButton.waitFor();
  assert.equal(await page.getByRole("link", { name: "New song" }).count(), 1);
  assert.equal(await page.getByRole("button", { name: /Add to outline/i }).count(), 0);
  assert.equal(await page.getByRole("group", { name: "Item type filters" }).count(), 0);
  assert.equal(await page.getByRole("listitem").count(), 8, "standalone mode contains songs only");
  assert.equal(await page.locator("[role=checkbox]").count(), 0, "selection controls start hidden");
  assert.equal(await page.getByRole("button", { name: "Sort library results" }).count(), 1);

  const narrowMetrics = await longTitleButton.locator("p.block").evaluate((element) => {
    const style = getComputedStyle(element);
    const bounds = element.getBoundingClientRect();
    return {
      whiteSpace: style.whiteSpace,
      height: bounds.height,
      width: bounds.width,
      text: element.textContent,
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
    };
  });
  assert.equal(narrowMetrics.whiteSpace, "normal", "narrow titles may wrap");
  assert(narrowMetrics.height > 24, "the long narrow title occupies multiple lines");
  assert.equal(narrowMetrics.text, longTitle, "the full title remains in the rendered row");
  assert(narrowMetrics.documentWidth <= narrowMetrics.viewportWidth, "ordinary browsing has no horizontal page overflow");
  await page.screenshot({ path: resolve(screenshotDir, "song-library-390.png"), fullPage: true });

  await page.getByRole("button", { name: `Actions for ${longTitle}` }).click();
  assert.equal(await page.getByRole("menuitem", { name: "View details" }).count(), 1);
  assert.equal(await page.getByRole("menuitem", { name: "Edit song" }).count(), 1);
  assert.equal(await page.getByRole("menuitem", { name: "Delete" }).count(), 1);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Select" }).click();
  await page.getByRole("button", { name: "Select all" }).click();
  assert.equal(await page.getByRole("status").filter({ hasText: "8 selected" }).count(), 1);
  assert.equal(await page.getByRole("button", { name: "Delete selected (8)" }).isEnabled(), true);
  await page.getByRole("button", { name: "Clear selection" }).click();
  assert.equal(await page.getByRole("status").filter({ hasText: "0 selected" }).count(), 1);
  await page.getByRole("button", { name: "Done" }).click();

  const search = page.getByRole("textbox", { name: "Search" });
  await search.fill("santo digno");
  const spanishSong = "Santo, Santo, Santo — El Señor es bueno";
  await page.getByRole("button", { name: `View song details for ${spanishSong}` }).waitFor();
  assert.equal(await page.getByRole("status").filter({ hasText: "1 song matches your search" }).count(), 1);
  await search.fill("Amazing Grace");
  const amazingGrace = page.getByRole("button", { name: "View song details for Amazing Grace" });
  await amazingGrace.waitFor();
  await amazingGrace.click();
  await page.getByRole("heading", { name: "Song details — Amazing Grace" }).waitFor();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await search.fill("unmatched phrase");
  await page.getByText("No songs match your search.").waitFor();
  await page.getByRole("listitem").filter({ hasText: "No songs match your search." })
    .getByRole("button", { name: "Clear search" }).click();
  await page.getByRole("button", { name: `View song details for ${longTitle}` }).waitFor();

  for (const width of [320, 360, 390, 430, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(150);
    assert.equal(await primaryNavigation.isVisible(), width < 1024, `shared primary navigation visibility at ${width}px`);
    if (width < 1024) {
      const destinations = await Promise.all((await primaryNavigation.getByRole("link").all()).map((link) => link.boundingBox()));
      assert(destinations.every((bounds) => bounds && bounds.height >= 44), `shared navigation targets meet 44px at ${width}px`);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow, false, `standalone library does not overflow at ${width}px`);
    await search.fill("Amazing Grace");
    await page.getByRole("button", { name: "View song details for Amazing Grace" }).waitFor();
    const clearButton = page.getByRole("button", { name: "Clear search" });
    if (width <= 768) {
      const clearBounds = await clearButton.boundingBox();
      const clearStyle = await clearButton.evaluate((element) => ({
        className: element.className,
        height: getComputedStyle(element).height,
        width: getComputedStyle(element).width,
        minHeight: getComputedStyle(element).minHeight,
        fontSize: getComputedStyle(document.documentElement).fontSize,
        ancestors: Array.from(element.parentElement?.parentElement?.parentElement?.parentElement?.parentElement?.parentElement ? [
          element.parentElement,
          element.parentElement?.parentElement,
          element.parentElement?.parentElement?.parentElement,
          element.parentElement?.parentElement?.parentElement?.parentElement,
          element.parentElement?.parentElement?.parentElement?.parentElement?.parentElement,
        ] : []).map((parent) => ({
          tag: parent.tagName,
          className: parent.className,
          zoom: getComputedStyle(parent).zoom,
          transform: getComputedStyle(parent).transform,
          fontSize: getComputedStyle(parent).fontSize,
        })),
      }));
      assert(clearBounds && clearBounds.width >= 44 && clearBounds.height >= 44, `search clear target meets 44px at ${width}px: ${JSON.stringify({ bounds: clearBounds, style: clearStyle })}`);
    }
    await clearButton.click();
    await page.getByRole("button", { name: `View song details for ${longTitle}` }).waitFor();
    if (width < 800) {
      assert.equal(await page.getByRole("button", { name: "Sort library results" }).count(), 1);
    } else {
      assert.equal(await page.getByRole("group", { name: "Sort library results by column" }).count(), 1);
      const name = await page.getByRole("button", { name: "Sort by Name", exact: true }).boundingBox();
      const updated = await page.getByRole("button", { name: "Sort by Updated", exact: true }).boundingBox();
      const updatedBy = await page.getByRole("button", { name: "Sort by Updated by", exact: true }).boundingBox();
      assert(name && updated && updatedBy);
      assert(name.width > updated.width && name.width > updatedBy.width, `Name receives the widest table column at ${width}px`);
    }
    await page.screenshot({ path: resolve(screenshotDir, `song-library-${width}.png`), fullPage: true });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("http://127.0.0.1:3116/e2e/song-library-responsive-fixture.html?access=view");
  await page.getByText("Read-only access. You can browse song details; editing is unavailable.").waitFor();
  assert.equal(await page.getByRole("link", { name: "New song" }).count(), 0);
  await page.getByRole("button", { name: `View song details for ${longTitle}` }).waitFor();
  await page.getByRole("button", { name: `Actions for ${longTitle}` }).click();
  assert.equal(await page.getByRole("menuitem", { name: "Edit song" }).count(), 0);
  assert.equal(await page.getByRole("menuitem", { name: "Delete" }).count(), 0);
  await page.keyboard.press("Escape");
  await page.screenshot({ path: resolve(screenshotDir, "song-library-read-only-390.png"), fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("http://127.0.0.1:3116/e2e/song-library-responsive-fixture.html?context=controller");
  await page.getByRole("button", { name: /Add to outline/i }).first().waitFor();
  assert.equal(await page.getByRole("group", { name: "Item type filters" }).count(), 1);
  assert.equal(await page.getByText("Welcome slides").count(), 1);
  assert.equal(await page.getByText("Five minute timer").count(), 1);
  assert.equal(await page.getByRole("button", { name: "Select" }).count(), 1);
  await page.screenshot({ path: resolve(screenshotDir, "controller-library-390.png"), fullPage: true });
  assert.deepEqual(pageErrors, [], "responsive library fixture has no browser errors");
  console.log(`PASS responsive Song Library at 320, 360, 390, 430, 768, 1024, and 1440px; search, details, read-only access, and controller behavior verified. Screenshots: ${screenshotDir}`);
} finally {
  await browser.close();
  await server.close();
}
