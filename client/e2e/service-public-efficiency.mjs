import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { build, preview } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const root = process.cwd();
const outDir = resolve(root, "node_modules/.cache/service-public-efficiency-build");
const viteOptions = {
  configFile: false,
  root,
  plugins: [react()],
  resolve: { alias: { "@": resolve(root, "src") } },
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(root, "e2e/service-public-efficiency-fixture.html"),
    },
  },
};

await build(viteOptions);
const server = await preview({
  ...viteOptions,
  preview: { host: "127.0.0.1", port: 3116, strictPort: true },
});
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("http://127.0.0.1:3116/e2e/service-public-efficiency-fixture.html");
  await page.getByRole("heading", { name: "Efficiency Demo Service" }).waitFor();
  await page.getByRole("heading", { name: "Stress item 120" }).waitFor();

  const sample = () => page.evaluate(() => ({
    domNodes: document.getElementsByTagName("*").length,
    loadedResources: performance.getEntriesByType("resource").length,
    jsHeapBytes: performance.memory?.usedJSHeapSize ?? null,
    serviceItems: Array.from(document.querySelectorAll("main h3"))
      .filter((heading) => heading.textContent?.startsWith("Stress item ")).length,
  }));

  const initial = await sample();
  assert.equal(initial.serviceItems, 120, "the demo fixture should render every service item");

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileScreenshot = resolve(root, "../artifacts/service-plan-content-chips/public-view-mobile-after.png");
  mkdirSync(dirname(mobileScreenshot), { recursive: true });
  await page.screenshot({ path: mobileScreenshot });

  await page.evaluate(() => window.setServicePublicFixtureRoute?.("/responsive-resources"));
  await page.getByRole("heading", { name: "Responsive resources" }).waitFor();
  const readResourceChips = () => page.evaluate(() => ({
    viewportWidth: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    chips: Array.from(document.querySelectorAll('[aria-label="Resources"]'))
      .flatMap((group) => Array.from(group.children))
      .map((element) => {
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
  }));

  const chipSizingSamples = [];
  for (const theme of ["dark", "light"]) {
    if (theme === "light") {
      await page.getByRole("button", { name: "Switch to light mode" }).click();
    }
    for (const width of [320, 360, 390, 767, 768, 1024, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const measured = await readResourceChips();
      const mobile = width < 768;
      const expectedHeight = mobile ? 32 : 28;
      const expectedFontSize = mobile ? "14px" : "12px";
      const expectedIconSize = mobile ? 16 : 14;
      assert.equal(measured.chips.length, 7, `${theme} ${width}px should render all seven resource chips`);
      assert.equal(measured.documentWidth, width, `${theme} ${width}px service viewer should not overflow horizontally`);
      assert.ok(measured.chips.some((chip) => chip.tag === "button"), "previewable resources should remain interactive");
      assert.ok(measured.chips.some((chip) => chip.tag === "span"), "read-only resources should remain non-interactive");
      for (const chip of measured.chips) {
        assert.ok(chip.height >= expectedHeight, `${theme} ${width}px ${chip.title} height should be at least ${expectedHeight}px: ${JSON.stringify(chip)}`);
        assert.equal(chip.fontSize, expectedFontSize, `${theme} ${width}px ${chip.title} font size`);
        assert.equal(chip.paddingLeft, "8px", `${theme} ${width}px ${chip.title} left padding`);
        assert.equal(chip.paddingRight, "8px", `${theme} ${width}px ${chip.title} right padding`);
        assert.equal(chip.gap, "4px", `${theme} ${width}px ${chip.title} internal gap`);
        assert.equal(chip.iconSize, expectedIconSize, `${theme} ${width}px ${chip.title} icon size`);
        assert.ok(chip.left >= 0 && chip.right <= width, `${theme} ${width}px ${chip.title} should fit the viewport`);
        assert.ok(chip.scrollWidth <= chip.clientWidth + 1, `${theme} ${width}px ${chip.title} should wrap without internal overflow`);
      }
      if (theme === "dark" && width === 320) {
        const longTitleChip = measured.chips.find((chip) => chip.title.startsWith("A long song title"));
        assert.ok(longTitleChip && longTitleChip.height > expectedHeight, "the long resource title should wrap and grow naturally on a narrow phone");
      }
      const normalChip = measured.chips.find((chip) => chip.title === "Call notes");
      const longTitleChip = measured.chips.find((chip) => chip.title.startsWith("A long song title"));
      chipSizingSamples.push({
        theme,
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
  }

  for (const width of [390, 768, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const readingBounds = await page.getByTestId("service-public-reading-width").boundingBox();
    assert.ok(readingBounds, `public reading column should render at ${width}px`);
    assert.ok(Math.abs(readingBounds.x + readingBounds.width / 2 - width / 2) <= 1,
      `public reading width should be centered at ${width}px: ${JSON.stringify(readingBounds)}`);
    assert.ok(readingBounds.x + readingBounds.width <= width + 1,
      `public reading column should not overflow at ${width}px`);
    if (width >= 1280) {
      assert.ok(readingBounds.width <= 780,
        `standalone no-team view should retain a purposeful reading width at ${width}px`);
    }
  }
  await page.setViewportSize({ width: 1100, height: 900 });
  for (const path of ["/viewer-teams", "/embedded"]) {
    for (const width of [390, 768, 1280, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((nextPath) => window.setServicePublicFixtureRoute?.(nextPath), path);
      if (path === "/embedded") {
        await page.getByRole("heading", { name: "Parent service page" }).waitFor();
      } else {
        await page.getByRole("complementary", { name: "Equipment assignments" }).waitFor();
      }
      await page.getByTestId("service-public-reading-width").waitFor();
      const reading = page.getByTestId("service-public-reading-width");
      const readingBounds = await reading.boundingBox();
      assert.ok(readingBounds && readingBounds.x >= 0 && readingBounds.x + readingBounds.width <= width + 1,
        `${path} reading layout should fit at ${width}px`);
      assert.ok(Math.abs(readingBounds.x + readingBounds.width / 2 - width / 2) <= 1,
        `${path} reading width should be centered at ${width}px`);
      if (path === "/embedded") {
        assert.equal(await page.getByRole("heading", { name: "Efficiency Demo Service" }).count(), 0,
          "embedded service view should not repeat identity already shown by its parent");
        assert.equal(await page.getByRole("button", { name: /Switch to/i }).count(), 1,
          "embedded service view should retain theme controls");
      } else {
        assert.equal(await page.getByRole("complementary", { name: "Equipment assignments" }).count(), 1,
          "team plans should retain the serving-team panel");
      }
    }
  }
  await page.evaluate(() => window.setServicePublicFixtureRoute?.("/viewer"));
  await page.getByRole("heading", { name: "Efficiency Demo Service" }).waitFor();
  await page.setViewportSize({ width: 1100, height: 900 });

  const resourceButton = page.getByRole("button", { name: "View Notes: Call sheet 1", exact: true });
  await resourceButton.click();
  await page.getByRole("dialog").waitFor();
  await page.getByRole("button", { name: "Close" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });

  const stableBaseline = await sample();
  const samples = [stableBaseline];
  for (let cycle = 0; cycle < 12; cycle += 1) {
    await page.evaluate(() => window.setServicePublicFixtureRoute?.("/home"));
    await page.getByRole("heading", { name: "Demo Home" }).waitFor();
    await page.evaluate(() => window.setServicePublicFixtureRoute?.("/viewer"));
    await page.getByRole("heading", { name: "Efficiency Demo Service" }).waitFor();
    samples.push(await sample());
  }

  await page.waitForTimeout(1_100);
  const afterClockTick = await sample();
  assert.equal(afterClockTick.serviceItems, initial.serviceItems, "clock updates should preserve the rendered service content");
  assert.equal(samples.at(-1)?.domNodes, stableBaseline.domNodes, "repeated route transitions should return to the same DOM size");
  assert.equal(samples.at(-1)?.serviceItems, stableBaseline.serviceItems, "repeated route transitions should preserve the item count");
  assert.deepEqual(pageErrors, [], "the public viewer fixture should not emit browser errors");

  console.log("PASS ServicePublicView retained stable content and resource chips met computed dimensions across themes/viewports");
  console.log(JSON.stringify({ initial, afterClockTick, chipSizingSamples, routeCycleSamples: samples }, null, 2));
} finally {
  await browser.close();
  await server.close();
}
