import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { build, preview } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const root = process.cwd();
const outDir = resolve(root, "node_modules/.cache/service-plan-refresh-build");
const viteOptions = {
  configFile: false,
  root,
  plugins: [react()],
  resolve: { alias: { "@": resolve(root, "src") } },
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(root, "e2e/service-plan-refresh-fixture.html"),
    },
  },
};
await build(viteOptions);

const server = await preview({
  ...viteOptions,
  preview: { host: "127.0.0.1", port: 3115, strictPort: true },
});
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("http://127.0.0.1:3115/e2e/service-plan-refresh-fixture.html");

  const scrollport = page.locator('[data-testid="floating-window"] .overflow-y-auto').first();
  const readingItem = page
    .getByRole("heading", { name: "Plan item 25" })
    .locator("xpath=../..");
  const controllerChipSelector = 'button[class*="min-h-[1.75rem]"], span[class*="min-h-[1.75rem]"]';
  const controllerChipSizingSamples = [];
  for (const width of [320, 360, 390, 767, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 760 });
    await page.reload();
    await readingItem.waitFor();
    await page.waitForFunction(() => {
      const windowElement = document.querySelector("[data-testid='floating-window']");
      return windowElement && getComputedStyle(windowElement).transform === "none";
    });
    const measured = await page.evaluate((selector) => ({
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      chips: Array.from(document.querySelectorAll(selector)).map((element) => {
        const style = getComputedStyle(element);
        const bounds = element.getBoundingClientRect();
        const icon = element.querySelector("svg");
        return {
          tag: element.tagName.toLowerCase(),
          title: element.textContent?.trim() || "",
          height: bounds.height,
          fontSize: style.fontSize,
          paddingLeft: style.paddingLeft,
          paddingRight: style.paddingRight,
          gap: style.columnGap,
          iconSize: icon ? icon.getBoundingClientRect().width : null,
          left: bounds.left,
          right: bounds.right,
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        };
      }),
    }), controllerChipSelector);
    const mobile = width < 768;
    const minimumHeight = mobile ? 32 : 28;
    const fontSize = mobile ? "14px" : "12px";
    const iconSize = mobile ? 16 : 14;
    assert.equal(measured.chips.length, 5, `${width}px controller should render all five content chips`);
    assert.equal(measured.documentWidth, width, `${width}px controller should not overflow horizontally`);
    assert.ok(measured.chips.some((chip) => chip.tag === "button"), "previewable Controller resources should remain interactive");
    assert.ok(measured.chips.some((chip) => chip.tag === "span"), "non-previewable Controller resources should remain read-only");
    for (const chip of measured.chips) {
      assert.ok(chip.height >= minimumHeight, `${width}px Controller ${chip.title} should be at least ${minimumHeight}px tall: ${JSON.stringify(chip)}`);
      assert.equal(chip.fontSize, fontSize, `${width}px Controller ${chip.title} font size`);
      assert.equal(chip.paddingLeft, "8px", `${width}px Controller ${chip.title} left padding`);
      assert.equal(chip.paddingRight, "8px", `${width}px Controller ${chip.title} right padding`);
      assert.equal(chip.gap, "4px", `${width}px Controller ${chip.title} internal gap`);
      assert.equal(chip.iconSize, iconSize, `${width}px Controller ${chip.title} icon size`);
      assert.ok(chip.left >= 0 && chip.right <= width, `${width}px Controller ${chip.title} should fit the viewport`);
      assert.ok(chip.scrollWidth <= chip.clientWidth + 1, `${width}px Controller ${chip.title} should wrap without internal overflow`);
    }
    if (width === 320) {
      const longSongChip = measured.chips.find((chip) => chip.title.startsWith("A long song title"));
      assert.ok(longSongChip && longSongChip.height > minimumHeight, "long Controller resource titles should wrap and grow naturally on a narrow phone");
    }
    const normalChip = measured.chips.find((chip) => chip.title === "Psalm 100:1–5");
    const longTitleChip = measured.chips.find((chip) => chip.title.startsWith("A long song title"));
    controllerChipSizingSamples.push({
      viewportWidth: width,
      documentWidth: measured.documentWidth,
      chipCount: measured.chips.length,
      interactiveCount: measured.chips.filter((chip) => chip.tag === "button").length,
      readOnlyCount: measured.chips.filter((chip) => chip.tag === "span").length,
      normalChip: normalChip && {
        height: normalChip.height,
        fontSize: normalChip.fontSize,
        iconSize: normalChip.iconSize,
        horizontalPadding: normalChip.paddingLeft,
        gap: normalChip.gap,
      },
      longTitleHeight: longTitleChip?.height,
    });
  }
  await page.setViewportSize({ width: 900, height: 700 });
  await page.reload();
  await readingItem.waitFor();
  await page.waitForFunction(() => {
    const windowElement = document.querySelector("[data-testid='floating-window']");
    return windowElement && getComputedStyle(windowElement).transform === "none";
  });

  const beforeTop = await readingItem.evaluate((element) => {
    const floatingWindow = element.closest('[data-testid="floating-window"]');
    const scrollContainer = floatingWindow?.querySelector(".overflow-y-auto");
    if (!(scrollContainer instanceof HTMLElement)) throw new Error("Missing FloatingWindow scroll container");
    scrollContainer.scrollTop +=
      element.getBoundingClientRect().top -
      scrollContainer.getBoundingClientRect().top -
      100;
    return element.getBoundingClientRect().top;
  });
  assert((await scrollport.evaluate((element) => element.scrollTop)) > 0, "the controller plan should be scrolled halfway down");

  const notes = readingItem.locator("details");
  await notes.locator("summary").click();
  assert.equal(await notes.evaluate((element) => element.open), true, "the visible item's notes should expand");
  const anchoredTop = await readingItem.evaluate((element) => element.getBoundingClientRect().top);
  assert(Number.isFinite(beforeTop), "the initial reading position should be measurable");

  await page.evaluate(() => window.applyServicePlanRefresh?.());
  await page.getByRole("heading", { name: "Inserted plan item" }).waitFor();
  await page.evaluate(() => new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));

  const afterTop = await readingItem.evaluate((element) => element.getBoundingClientRect().top);
  assert(
    Math.abs(afterTop - anchoredTop) <= 4,
    `the visible Controller item moved from ${anchoredTop}px to ${afterTop}px after an in-place plan refresh`,
  );
  assert.equal(await notes.evaluate((element) => element.open), true, "expanded notes should stay open during the update");
  console.log("PASS real ControllerServicePlanView resource chips met computed dimensions and preserve reading position after insertion");

  const nextItem = page
    .getByRole("heading", { name: "Plan item 26" })
    .locator("xpath=../..");
  const beforeDeleteTop = await nextItem.evaluate((element) => element.getBoundingClientRect().top);
  await page.evaluate(() => window.removeServicePlanItem?.("item-25"));
  await readingItem.waitFor({ state: "detached" });
  await page.evaluate(() => new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))));
  const afterDeleteTop = await nextItem.evaluate((element) => element.getBoundingClientRect().top);
  const scrollTopAfterDelete = await scrollport.evaluate((element) => element.scrollTop);
  const scrollportBounds = await scrollport.boundingBox();
  assert(scrollTopAfterDelete > 0, "deleting the visible Controller item should not reset the plan to its beginning");
  assert(scrollportBounds, "the Controller scroll container should have browser bounds");
  assert(
    afterDeleteTop >= scrollportBounds.y && afterDeleteTop < scrollportBounds.y + scrollportBounds.height,
    "the nearest surviving item should remain in the visible reading area after deletion",
  );
  assert(
    Math.abs(afterDeleteTop - beforeDeleteTop) <= 100,
    `the nearest Controller item moved from ${beforeDeleteTop}px to ${afterDeleteTop}px after deletion`,
  );
  assert.deepEqual(pageErrors, [], "the controller fixture should not emit browser errors");
  console.log("PASS real ControllerServicePlanView retains a nearby reading position when its visible item is deleted");
  console.log(JSON.stringify({ controllerChipSizingSamples }, null, 2));
} finally {
  await browser.close();
  await server.close();
}
