import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { build, preview } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const root = process.cwd();
const baselinePath = resolve(root, "src/pages/ServicePublicViewScreenshotBaseline.tsx");
const outDir = resolve(root, "node_modules/.cache/platform-ux-parity-build");
const screenshotDirectory = resolve(root, "../artifacts/platform-ux-parity");
const notesScreenshotDirectory = resolve(screenshotDirectory, "active-notes");
const baselineSource = execFileSync(
  "git",
  ["show", "HEAD:client/src/pages/ServicePublicView.tsx"],
  { cwd: root, encoding: "utf8" },
);

assert.equal(existsSync(baselinePath), false, "temporary baseline component path is unused");
writeFileSync(baselinePath, baselineSource, "utf8");

const viteOptions = {
  configFile: false,
  root,
  plugins: [react()],
  resolve: {
    alias: [
      { find: "@", replacement: resolve(root, "src") },
      {
        find: /^.*\/context\/churchServiceTimeZone$/,
        replacement: resolve(root, "e2e/service-plan-editor-performance-timezone.ts"),
      },
    ],
  },
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: {
      input: {
        platformUxParity: resolve(root, "e2e/platform-ux-parity-screenshots-fixture.html"),
        servicePlanEditor: resolve(root, "e2e/service-plan-editor-performance-fixture.html"),
      },
    },
  },
};

let server;
let browser;
try {
  await build(viteOptions);
  server = await preview({
    ...viteOptions,
    preview: { host: "127.0.0.1", port: 3120, strictPort: true },
  });
  browser = await chromium.launch({ headless: true });
  mkdirSync(screenshotDirectory, { recursive: true });
  mkdirSync(notesScreenshotDirectory, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.on("pageerror", (error) => console.error("Browser page error:", error.message));

  await page.addInitScript(() => {
    const resultListeners = new Set();
    window.__ELECTRON__ = true;
    window.electronAPI = {
      isElectron: async () => true,
      findInPage: async (request) => {
        setTimeout(() => {
          for (const listener of resultListeners) {
            listener({
              sessionId: request.sessionId,
              activeMatchOrdinal: 1,
              matches: 3,
              finalUpdate: true,
            });
          }
        }, 25);
        return true;
      },
      stopFindInPage: async () => true,
      onFindInPageResults: (listener) => {
        resultListeners.add(listener);
        return () => resultListeners.delete(listener);
      },
    };
  });

  const setRoute = async (path) => {
    await page.evaluate((nextPath) => window.setPlatformUxScreenshotRoute(nextPath), path);
    await page.getByRole("heading", { name: "Sunday Morning Service" }).waitFor();
  };

  await page.goto("http://127.0.0.1:3120/e2e/platform-ux-parity-screenshots-fixture.html");
  await page.getByRole("heading", { name: "Sunday Morning Service" }).waitFor();

  await page.screenshot({
    path: resolve(screenshotDirectory, "before-desktop-existing-controls.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: resolve(screenshotDirectory, "before-mobile-existing-controls.png"),
    fullPage: true,
  });

  for (const { width, height, label } of [
    { width: 1440, height: 960, label: "desktop" },
    { width: 390, height: 844, label: "mobile" },
  ]) {
    await setRoute("/after");
    await page.setViewportSize({ width, height });
    await page.getByRole("button", { name: "Service options" }).click();
    await page.getByRole("menuitem", { name: /^Notes/ }).waitFor();
    await page.screenshot({
      path: resolve(screenshotDirectory, `after-${label}-overflow.png`),
    });

    await page.getByRole("menuitem", { name: /^Notes/ }).click();
    await page.getByRole("menuitemcheckbox", { name: "Hide notes" }).waitFor();
    await page.screenshot({
      path: resolve(screenshotDirectory, `after-${label}-notes-submenu.png`),
    });
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Service options" }).click();
    await page.getByRole("menuitem", { name: "Find on page" }).click();
    await page.getByRole("search", { name: "Find on page" }).waitFor();
    await page.getByRole("searchbox", { name: "Find on page" }).fill("service");
    await page.getByText("1 of 3").waitFor();
    await page.screenshot({
      path: resolve(screenshotDirectory, `after-${label}-find-simulated-electron.png`),
    });
    await page.getByRole("button", { name: "Close find" }).click();
  }

  const resetPublicView = async ({ width, height, theme = "dark" }) => {
    await page.setViewportSize({ width, height });
    await page.goto("http://127.0.0.1:3120/e2e/platform-ux-parity-screenshots-fixture.html");
    await page.evaluate((nextTheme) => {
      localStorage.clear();
      localStorage.setItem("worshipsyncServicePublicTheme", nextTheme);
    }, theme);
    await setRoute("/after");
  };

  const openNotesSubmenu = async () => {
    await page.getByRole("button", { name: "Service options" }).click();
    await page.getByRole("menuitem", { name: "Notes: All" }).click();
    await page.getByRole("menuitemcheckbox", { name: "Hide notes" }).waitFor();
    await page.waitForTimeout(200);
  };

  await resetPublicView({ width: 1440, height: 960 });
  await page.screenshot({
    path: resolve(notesScreenshotDirectory, "desktop-default-unfiltered.png"),
    fullPage: true,
  });

  await openNotesSubmenu();
  await page.getByRole("menuitemradio", { name: "Media Team" }).click();
  const publicTeamChip = page.getByRole("button", {
    name: "Open Notes filters: Notes filtered by team: Media Team",
  });
  await publicTeamChip.waitFor();
  await page.screenshot({
    path: resolve(notesScreenshotDirectory, "desktop-team-filter.png"),
    fullPage: true,
  });
  await publicTeamChip.click();
  await page.getByRole("menuitemcheckbox", { name: "Hide notes" }).waitFor();
  await page.waitForTimeout(200);
  await page.screenshot({
    path: resolve(notesScreenshotDirectory, "desktop-notes-submenu-from-chip.png"),
    fullPage: true,
  });

  await resetPublicView({ width: 1440, height: 960 });
  await openNotesSubmenu();
  await page.getByRole("menuitem", { name: "Filter by role" }).click();
  await page.getByRole("button", { name: "Text Master" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", {
    name: "Open Notes filters: Notes filtered by role: Text Master",
  }).waitFor();
  await page.screenshot({
    path: resolve(notesScreenshotDirectory, "desktop-role-filter.png"),
    fullPage: true,
  });

  await resetPublicView({ width: 1440, height: 960 });
  await openNotesSubmenu();
  await page.getByRole("menuitemcheckbox", { name: "Hide notes" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Open Notes filters: Notes hidden" }).waitFor();
  await page.screenshot({
    path: resolve(notesScreenshotDirectory, "desktop-notes-hidden.png"),
    fullPage: true,
  });

  await resetPublicView({ width: 390, height: 844 });
  await openNotesSubmenu();
  await page.getByRole("menuitemradio", { name: "Media Team" }).click();
  const mobileTeamChip = page.getByRole("button", {
    name: "Open Notes filters: Notes filtered by team: Media Team",
  });
  await mobileTeamChip.waitFor();
  const mobileHitTargets = await Promise.all([
    mobileTeamChip.evaluate((element) => {
      const { width, height } = element.getBoundingClientRect();
      return { width, height };
    }),
    page.getByRole("button", {
      name: "Clear Notes filter: Notes filtered by team: Media Team",
    }).evaluate((element) => {
      const { width, height } = element.getBoundingClientRect();
      return { width, height };
    }),
  ]);
  assert(mobileHitTargets.every(({ width, height }) => width >= 44 && height >= 44));
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
    "mobile service viewer has no horizontal overflow with the active filter",
  );
  await page.screenshot({
    path: resolve(notesScreenshotDirectory, "mobile-team-filter.png"),
    fullPage: true,
  });
  await mobileTeamChip.click();
  await page.getByRole("menuitemcheckbox", { name: "Hide notes" }).waitFor();
  await page.waitForTimeout(200);
  await page.screenshot({
    path: resolve(notesScreenshotDirectory, "mobile-notes-submenu-from-chip.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 320, height: 740 });
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
    "narrow phone service viewer has no horizontal overflow with the Notes submenu open",
  );
  await page.screenshot({
    path: resolve(notesScreenshotDirectory, "narrow-phone-notes-submenu-from-chip.png"),
    fullPage: true,
  });

  await resetPublicView({ width: 820, height: 900 });
  await openNotesSubmenu();
  await page.getByRole("menuitemradio", { name: "Media Team" }).click();
  await page.screenshot({
    path: resolve(notesScreenshotDirectory, "tablet-team-filter.png"),
    fullPage: true,
  });

  await resetPublicView({ width: 1440, height: 960, theme: "light" });
  await openNotesSubmenu();
  await page.getByRole("menuitemradio", { name: "Media Team" }).click();
  await page.screenshot({
    path: resolve(notesScreenshotDirectory, "desktop-team-filter-light.png"),
    fullPage: true,
  });

  await page.evaluate(() => localStorage.clear());
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    let payload;
    if (path.includes("/service-plans/") && request.method() === "GET") {
      await page.waitForFunction(() => Boolean(window.__servicePlanFixturePlan));
      payload = { success: true, servicePlan: await page.evaluate(() => window.__servicePlanFixturePlan) };
    } else if (path.endsWith("/service-plan-templates")) {
      payload = { success: true, templates: [] };
    } else if (path.endsWith("/service-plan-assignment-history")) {
      payload = { success: true, values: [] };
    } else if (path.endsWith("/service-plan-microphones")) {
      payload = { success: true, microphones: [], audiences: [] };
    } else if (path.endsWith("/service-equipment")) {
      payload = { success: true, equipment: [] };
    } else {
      payload = { success: true };
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(payload),
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("http://127.0.0.1:3120/e2e/service-plan-editor-performance-fixture.html?items=12");
  await page.addStyleTag({
    content: "html, body, #root { height: 100%; margin: 0; } #root { display: flex; flex-direction: column; }",
  });
  await page.getByRole("button", { name: "Plan actions" }).waitFor();
  await page.getByRole("button", { name: "Plan actions" }).click();
  await page.getByRole("menuitem", { name: /^Notes:/ }).click();
  await page.getByRole("menuitemradio", { name: "Band" }).click();
  await page.getByRole("button", {
    name: "Open Notes filters: Notes filtered by team: Band",
  }).waitFor();
  const editorPlanList = page.getByRole("region", { name: "Service plan" });
  await editorPlanList.evaluate((element) => {
    element.dispatchEvent(new WheelEvent("wheel", { deltaY: 120, bubbles: true }));
    element.scrollTop = 120;
    element.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await page.getByRole("button", { name: "Show service details" }).waitFor();
  await page.screenshot({
    path: resolve(notesScreenshotDirectory, "editor-mobile-collapsed-header.png"),
  });
  await page.getByRole("button", {
    name: "Open Notes filters: Notes filtered by team: Band",
  }).click();
  await page.getByRole("menuitemcheckbox", { name: "Hide notes" }).waitFor();
  await page.waitForTimeout(200);
  await page.screenshot({
    path: resolve(notesScreenshotDirectory, "editor-mobile-collapsed-submenu-from-chip.png"),
  });

  console.log(JSON.stringify({
    screenshots: screenshotDirectory,
    activeNotesScreenshots: notesScreenshotDirectory,
    note: "Before images use the HEAD ServicePublicView. After Find images use a Playwright Electron bridge stub for overlay layout only; active Notes screenshots use real service viewer and editor components with fixture data.",
  }, null, 2));
} finally {
  await browser?.close();
  if (server) await server.httpServer.close();
  rmSync(baselinePath, { force: true });
}
