import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { build, preview } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const root = process.cwd();
const outDir = resolve(root, "node_modules/.cache/control-sizing-build");
const screenshotDir = resolve(root, "node_modules/.cache/control-sizing-screenshots");
const viteOptions = {
  configFile: false,
  root,
  plugins: [react()],
  resolve: { alias: { "@": resolve(root, "src") } },
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: { input: resolve(root, "e2e/control-sizing.html") },
  },
};

await mkdir(screenshotDir, { recursive: true });
await build(viteOptions);
const server = await preview({ ...viteOptions, preview: { host: "127.0.0.1", port: 3129, strictPort: true } });
const browser = await chromium.launch({ headless: true });

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, hasTouch: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://127.0.0.1:3129/e2e/control-sizing.html");
  const measure = (locator) => locator.evaluate((element) => element.getBoundingClientRect().height);
  const measureIconAndGap = (button) => {
    const icon = button.querySelector("svg").getBoundingClientRect();
    const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    let textNode = walker.nextNode();
    while (textNode && !textNode.textContent?.trim()) textNode = walker.nextNode();
    const range = document.createRange();
    range.selectNodeContents(textNode);
    const text = range.getBoundingClientRect();
    return {
      iconWidth: icon.width,
      iconHeight: icon.height,
      gap: Math.round((text.left - icon.right) * 100) / 100,
      cssGap: Number.parseFloat(getComputedStyle(button).columnGap),
    };
  };
  const desktopControls = [
    page.getByRole("button", { name: "Save", exact: true }),
    page.getByRole("button", { name: "Save with icon" }),
    page.getByRole("button", { name: "Primitive action" }),
    page.getByRole("button", { name: "Primitive icon", exact: true }),
    page.getByRole("button", { name: "Primitive icon action" }),
    page.getByRole("textbox", { name: "Name" }),
    page.getByRole("combobox", { name: "Library" }),
    page.getByRole("textbox", { name: "Search songs" }),
    page.getByRole("tab", { name: "Lyrics" }),
    page.getByRole("button", { name: "Actions" }),
    page.locator("label").filter({ hasText: "Enable selection" }),
    page.locator("label").filter({ hasText: "Morning service" }),
    page.getByRole("switch", { name: "Show clock:" }),
  ];
  for (const control of desktopControls) {
    const height = await measure(control);
    assert(Math.abs(height - 32) <= 1, `shared desktop control is 32px (measured ${height})`);
  }
  const appIconMetrics = await page.getByRole("button", { name: "Save with icon" }).evaluate(measureIconAndGap);
  const primitiveIconMetrics = await page.getByRole("button", { name: "Primitive icon", exact: true }).evaluate(measureIconAndGap);
  assert.deepEqual(appIconMetrics, { iconWidth: 16, iconHeight: 16, gap: 6, cssGap: 6 }, "app Button renders a 16px icon with a 6px label gap");
  assert.deepEqual(primitiveIconMetrics, { iconWidth: 16, iconHeight: 16, gap: 8, cssGap: 8 }, "UI Button primitive renders a 16px icon with an 8px label gap");
  assert.equal(await measure(page.getByRole("button", { name: "Continue" })), 44, "prominent Button is 44px on desktop");
  assert.equal(await measure(page.getByRole("button", { name: "Clear search" })), 32, "search icon action is 32px on desktop");
  await page.screenshot({ path: resolve(screenshotDir, "controls-desktop-1280.png"), fullPage: true });

  await page.setViewportSize({ width: 768, height: 900 });
  for (const control of desktopControls) {
    const height = await measure(control);
    assert(Math.abs(height - 32) <= 1, `shared 768px desktop control is 32px (measured ${height})`);
  }
  assert(Math.abs((await measure(page.getByRole("button", { name: "Continue" }))) - 44) <= 1, "prominent Button stays larger at 768px");
  await page.screenshot({ path: resolve(screenshotDir, "controls-desktop-768.png"), fullPage: true });

  await page.getByRole("tab", { name: "Lyrics" }).click();
  await page.getByRole("tab", { name: "Lyrics" }).press("ArrowRight");
  const resourceTab = page.getByRole("tab", { name: "Resources" });
  assert.equal(await resourceTab.evaluate((element) => document.activeElement === element), true, "tabs support arrow-key movement");
  assert.notEqual(await resourceTab.evaluate((element) => getComputedStyle(element).boxShadow), "none", "keyboard focus remains visible");

  const mobilePage = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  mobilePage.on("pageerror", (error) => errors.push(error.message));
  await mobilePage.goto("http://127.0.0.1:3129/e2e/control-sizing.html");
  const mobileControls = [
    mobilePage.getByRole("button", { name: "Save", exact: true }),
    mobilePage.getByRole("button", { name: "Save with icon" }),
    mobilePage.getByRole("button", { name: "Primitive action" }),
    mobilePage.getByRole("button", { name: "Primitive icon", exact: true }),
    mobilePage.getByRole("button", { name: "Primitive icon action" }),
    mobilePage.getByRole("textbox", { name: "Name" }),
    mobilePage.getByRole("combobox", { name: "Library" }),
    mobilePage.getByRole("textbox", { name: "Search songs" }),
    mobilePage.getByRole("tab", { name: "Lyrics" }),
    mobilePage.getByRole("button", { name: "Actions" }),
    mobilePage.locator("label").filter({ hasText: "Enable selection" }),
    mobilePage.locator("label").filter({ hasText: "Morning service" }),
    mobilePage.getByRole("switch", { name: "Show clock:" }),
  ];
  for (const [index, control] of mobileControls.entries()) {
    const height = await measure(control);
    assert(height >= 44, `shared mobile target ${index + 1} is at least 44px (measured ${height}; classes: ${await control.getAttribute("class")})`);
  }
  for (const [label, expectedGap] of [["Save with icon", 6], ["Primitive icon", 8]]) {
    const metrics = await mobilePage.getByRole("button", { name: label, exact: true }).evaluate(measureIconAndGap);
    assert.deepEqual(metrics, { iconWidth: 16, iconHeight: 16, gap: expectedGap, cssGap: expectedGap }, `${label} keeps its compact icon and gap on mobile`);
  }
  assert(await mobilePage.getByRole("switch", { name: "Show clock:" }).evaluate((element) => element.getBoundingClientRect().width) >= 44, "switch itself has a 44px mobile hit area width");
  assert.equal(await measure(mobilePage.getByRole("button", { name: "Continue" })), 44, "prominent Button remains a 44px mobile target");
  assert.equal(await measure(mobilePage.getByRole("button", { name: "Clear search" })), 44, "search icon action meets the mobile target");
  await mobilePage.getByRole("combobox", { name: "Library" }).click();
  await mobilePage.waitForTimeout(250);
  const mobileOption = await measure(mobilePage.getByRole("option", { name: "Resources" }));
  assert(mobileOption >= 44, `select options retain mobile touch targets (measured ${mobileOption})`);
  await mobilePage.keyboard.press("Escape");
  await mobilePage.evaluate(() => { document.documentElement.style.fontSize = "20px"; });
  assert((await measure(mobilePage.getByRole("tab", { name: "Lyrics" }))) >= 44, "tabs accommodate larger text without shrinking touch targets");
  await mobilePage.evaluate(() => { document.documentElement.style.removeProperty("font-size"); });
  await mobilePage.screenshot({ path: resolve(screenshotDir, "controls-mobile-390.png"), fullPage: true });
  assert.deepEqual(errors, [], "shared controls render without browser errors");
  console.log("PASS shared control sizing: desktop 32px, mobile targets >=44px, prominent variant, dropdown, tabs, focus, text scaling.");
  console.log(`Screenshots: ${screenshotDir}`);
} finally {
  await browser.close();
  await server.httpServer.close();
}
