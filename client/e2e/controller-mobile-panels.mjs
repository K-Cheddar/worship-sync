import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { build, preview } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const root = process.cwd();
const output = await mkdtemp(join(tmpdir(), "worshipsync-controller-mobile-"));
const screenshots = resolve(root, ".artifacts/mobile-controller-layout");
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
      outDir: output,
      emptyOutDir: true,
      rollupOptions: {
        input: {
          controller: resolve(root, "e2e/song-library-responsive-fixture.html"),
          bible: resolve(root, "e2e/controller-mobile-bible-fixture.html"),
        },
      },
    },
  });
  server = await preview({
    configFile: false,
    root,
    build: { outDir: output },
    preview: { host: "127.0.0.1", port: 3120, strictPort: true },
  });
  browser = await chromium.launch({ headless: true });
  await mkdir(screenshots, { recursive: true });

  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const controllerUrl = "http://127.0.0.1:3120/e2e/song-library-responsive-fixture.html?controller-library=1&access=full";
  const panelNavigation = page.getByTestId("controller-mobile-panel-navigation");
  const outlineControl = page.getByRole("button", { name: "Open Outline panel" });
  const mediaControl = page.getByRole("button", { name: "Open Media panel" });
  const main = page.getByTestId("controller-library-panel");

  for (const [width, height] of [[375, 667], [390, 844], [440, 956], [768, 1024], [1024, 768], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    const mode = width === 390 || width === 440 ? "present" : "edit";
    await page.goto(`${controllerUrl}&mode=${mode}`);
    await main.waitFor();
    if (width < 1024) {
      await assert.doesNotReject(() => panelNavigation.waitFor({ state: "visible" }));
      const navBounds = await panelNavigation.boundingBox();
      assert.ok(navBounds && Math.abs(navBounds.height - 44) <= 1,
        `mobile panel bar should be 44px high at ${width}px: ${JSON.stringify(navBounds)}`);
      assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= width,
        `controller screen has horizontal overflow at ${width}px`);
      const widthBeforePanel = await main.evaluate((element) => element.getBoundingClientRect().width);

      await outlineControl.click();
      assert.equal(await page.getByRole("button", { name: "Close Outline panel" }).getAttribute("aria-expanded"), "true");
      assert.ok((await page.getByTestId("controller-left-panel").boundingBox())?.width > 0);
      assert.equal(await main.evaluate((element) => element.getBoundingClientRect().width), widthBeforePanel,
        "opening outline overlays the controller content without resizing it");
      assert.equal(await page.getByRole("button", { name: "Open Media panel" }).getAttribute("aria-expanded"), "false");

      await mediaControl.click();
      assert.equal(await page.getByRole("button", { name: "Open Outline panel" }).getAttribute("aria-expanded"), "false");
      assert.equal(await page.getByRole("button", { name: "Close Media panel" }).getAttribute("aria-expanded"), "true");
      await page.getByRole("textbox").first().click();
      assert.equal(await mediaControl.getAttribute("aria-expanded"), "false",
        "outside interaction dismisses the open panel");
      await mediaControl.click();
      await page.getByRole("button", { name: "Close Media panel" }).click();
      assert.equal(await mediaControl.getAttribute("aria-expanded"), "false");

      if (width === 375 || width === 440) {
        await page.screenshot({
          path: join(screenshots, `after-panels-${width}x${height}.png`),
          fullPage: false,
          animations: "disabled",
        });
        await outlineControl.click();
        await page.screenshot({
          path: join(screenshots, `after-outline-open-${width}x${height}.png`),
          fullPage: false,
          animations: "disabled",
        });
      }
    } else {
      assert.equal(await panelNavigation.isVisible(), false, `mobile panel bar is hidden at ${width}px`);
    }
  }

  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto("http://127.0.0.1:3120/e2e/song-library-responsive-fixture.html?controller-library=1&access=viewer");
  await panelNavigation.waitFor();
  assert.equal(await page.getByRole("button", { name: "Open Outline panel" }).count(), 1);
  assert.equal(await page.getByRole("button", { name: "Open Media panel" }).count(), 0,
    "view-only access omits media panel navigation");

  const bibleUrl = "http://127.0.0.1:3120/e2e/controller-mobile-bible-fixture.html";
  await page.route("**/api/churches/controller-mobile-bible-fixture-church/default-bible-version", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, defaultBibleVersion: "nlt" }),
    }),
  );
  for (const [width, height] of [[320, 640], [360, 740], [375, 667], [390, 844], [440, 956], [768, 1024], [1024, 768], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await page.goto(bibleUrl);
    await page.getByRole("heading", { name: "Bible controller" }).waitFor();
    const columns = page.getByTestId("bible-selector-columns");
    await columns.waitFor();
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= width,
      `Bible screen has horizontal overflow at ${width}px`);
    const columnBounds = await page.locator("#bible-section-book, #bible-section-chapter, #bible-section-Start, #bible-section-End").evaluateAll((elements) => elements.map((element) => {
      const bounds = element.getBoundingClientRect();
      return { x: bounds.x, right: bounds.right, width: bounds.width };
    }));
    assert.equal(columnBounds.length, 4);
    assert.ok(columnBounds.every((bounds) => bounds.width > 0 && bounds.x >= 0 && bounds.right <= width),
      `Bible selector columns should fit at ${width}px: ${JSON.stringify(columnBounds)}`);
    const selectorScroll = await page.locator(
      "#bible-section-book, #bible-section-chapter, #bible-section-Start, #bible-section-End",
    ).evaluateAll((lists) => lists.map((list) => ({
      overflowY: getComputedStyle(list).overflowY,
      clientHeight: list.clientHeight,
      scrollHeight: list.scrollHeight,
      parentHeight: list.parentElement?.clientHeight,
      grandparentHeight: list.parentElement?.parentElement?.clientHeight,
      gridHeight: document.querySelector("[data-testid='bible-selector-columns']")?.clientHeight,
      gridRows: document.querySelector("[data-testid='bible-selector-columns']")
        ? getComputedStyle(document.querySelector("[data-testid='bible-selector-columns']")).gridTemplateRows
        : "none",
      ancestors: (() => {
        const result = [];
        let node = document.querySelector("[data-testid='bible-selector-columns']");
        for (let depth = 0; node && depth < 7; depth += 1, node = node.parentElement) {
          const style = getComputedStyle(node);
          result.push({ tag: node.tagName, className: node.className, height: node.clientHeight,
            cssHeight: style.height, minHeight: style.minHeight, flex: style.flex });
        }
        return result;
      })(),
    })));
    assert.ok(
      selectorScroll.every(({ overflowY }) => overflowY === "auto") &&
        selectorScroll.some(({ clientHeight, scrollHeight }) => scrollHeight > clientHeight),
      `Bible columns retain independent vertical scrolling when their content overflows at ${width}x${height}: ${JSON.stringify(selectorScroll)}`,
    );
    const importButton = page.getByRole("button", { name: "Import" });
    assert.ok((await importButton.boundingBox())?.height === 32, "Bible import launcher is 32px high");
    const version = page.getByRole("combobox", { name: "Version:" });
    assert.ok((await version.boundingBox())?.height === 32, "Bible version selector is 32px high");
    assert.equal(await page.getByRole("button", { name: "Set default Bible version" }).count(), 1,
      "the controller Bible page shows default settings to its administrator");

    const toolbarLayout = await page.evaluate(() => {
      const toolbar = document.querySelector("[data-testid='bible-toolbar']");
      const versionGroup = document.querySelector("[data-testid='bible-version-controls']");
      const searchGroup = document.querySelector("[data-testid='bible-search-controls']");
      const tabs = document.querySelector("[data-testid='bible-toolbar'] > .basis-full");
      if (!toolbar || !versionGroup || !searchGroup) return null;
      const toolbarBounds = toolbar.getBoundingClientRect();
      const versionBounds = versionGroup.getBoundingClientRect();
      const searchBounds = searchGroup.getBoundingClientRect();
      const tabsBounds = tabs?.getBoundingClientRect();
      return {
        width: toolbarBounds.width,
        version: { x: versionBounds.x, right: versionBounds.right, y: versionBounds.y, width: versionBounds.width },
        search: { x: searchBounds.x, right: searchBounds.right, y: searchBounds.y, width: searchBounds.width },
        tabs: tabsBounds ? { y: tabsBounds.y, width: tabsBounds.width } : null,
      };
    });
    assert.ok(toolbarLayout, `Bible toolbar renders at ${width}px`);
    const groupsShareRow = Math.abs(toolbarLayout.version.y - toolbarLayout.search.y) < 1;
    assert.equal(groupsShareRow, toolbarLayout.width >= 368,
      `Bible toolbar groups wrap according to panel width at ${width}px: ${JSON.stringify(toolbarLayout)}`);
    assert.ok(toolbarLayout.version.x >= 0 && toolbarLayout.search.right <= width,
      `Bible toolbar groups stay within the viewport at ${width}px: ${JSON.stringify(toolbarLayout)}`);
    if (!groupsShareRow) {
      assert.ok(Math.abs(toolbarLayout.version.width - toolbarLayout.width) < 1,
        `the version group fills its wrapped row at ${width}px`);
      assert.ok(Math.abs(toolbarLayout.search.width - toolbarLayout.width) < 1,
        `the search group fills its wrapped row at ${width}px`);
    }
    if (width < 1024) {
      assert.ok(toolbarLayout.tabs && toolbarLayout.tabs.y > Math.max(toolbarLayout.version.y, toolbarLayout.search.y),
        `mobile Verse Selector tabs stay on their own row at ${width}px`);
      assert.ok(Math.abs(toolbarLayout.tabs.width - toolbarLayout.width) < 1,
        `mobile Verse Selector tabs fill their row at ${width}px`);
    }

    if (width === 375 || width === 440) {
      await page.screenshot({
        path: join(screenshots, `after-bible-${width}x${height}.png`),
        fullPage: false,
        animations: "disabled",
      });
      const longBook = page.getByRole("button", { name: "Song of Solomon", exact: true });
      const longBookTextFits = await longBook.evaluate((element) =>
        element.scrollWidth <= element.clientWidth && element.innerText.trim() === "Song of Solomon",
      );
      assert.ok(longBookTextFits, "long Bible book names remain fully readable within the book column");
      await page.goto(`${bibleUrl}?long-verse=1`);
      await page.getByRole("heading", { name: "Bible controller" }).waitFor();
      assert.equal(await page.getByTestId("mobile-bible-fixture-state").innerText(), "18:118:176",
        "the regression fixture starts on Psalm 119 with 176 verse numbers");
      assert.match(await page.locator("#bible-section-book-18").getAttribute("class"), /bg-gray-900/);
      assert.match(await page.locator("#bible-section-chapter-118").getAttribute("class"), /bg-gray-900/);
      await page.waitForFunction(() => [
        ["bible-section-book", "bible-section-book-18"],
        ["bible-section-chapter", "bible-section-chapter-118"],
        ["bible-section-End", "bible-section-End-175"],
      ].every(([listId, optionId]) => {
        const list = document.getElementById(listId);
        const option = document.getElementById(optionId);
        if (!list || !option) return false;
        const listBounds = list.getBoundingClientRect();
        const optionBounds = option.getBoundingClientRect();
        return optionBounds.top >= listBounds.top && optionBounds.bottom <= listBounds.bottom;
      }), undefined, { timeout: 6000 });
      const verse176 = page.locator("#bible-section-Start-175");
      await verse176.waitFor({ state: "attached" });
      const threeDigitVerseFits = await verse176.evaluate((element) =>
        element.innerText.trim() === "176" && element.scrollWidth <= element.clientWidth,
      );
      assert.ok(threeDigitVerseFits, `three-digit verse numbers fit the selector at ${width}px`);
    }
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(bibleUrl);
  await page.getByRole("heading", { name: "Bible controller" }).waitFor();
  await page.locator("main > div").evaluate((panel) => {
    panel.style.width = "390px";
    panel.style.maxWidth = "390px";
  });
  const narrowPanelLayout = await page.evaluate(() => {
    const toolbar = document.querySelector("[data-testid='bible-toolbar']");
    const versionGroup = document.querySelector("[data-testid='bible-version-controls']");
    const searchGroup = document.querySelector("[data-testid='bible-search-controls']");
    if (!toolbar || !versionGroup || !searchGroup) return null;
    return {
      width: toolbar.getBoundingClientRect().width,
      versionY: versionGroup.getBoundingClientRect().y,
      searchY: searchGroup.getBoundingClientRect().y,
    };
  });
  assert.ok(narrowPanelLayout && narrowPanelLayout.width < 368,
    `the desktop fixture has a narrow Bible panel: ${JSON.stringify(narrowPanelLayout)}`);
  assert.notEqual(narrowPanelLayout.versionY, narrowPanelLayout.searchY,
    `a narrow Bible panel wraps even inside a wide desktop viewport: ${JSON.stringify(narrowPanelLayout)}`);

  assert.deepEqual(pageErrors, [], `browser page errors: ${pageErrors.join("; ")}`);
  console.log(`Controller panel and Bible layout checks passed; screenshots saved to ${screenshots}`);
} finally {
  await browser?.close();
  await server?.httpServer?.close();
  await rm(output, { recursive: true, force: true });
}
