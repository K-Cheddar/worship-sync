import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build, preview } from "vite";
import react from "@vitejs/plugin-react";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const root = process.cwd();
const buildDirectory = await mkdtemp(join(tmpdir(), "worshipsync-home-launcher-"));
const outputDirectory = join(buildDirectory, "dist");
const screenshotDirectory = process.env.WORSHIPSYNC_HOME_SCREENSHOT_DIR;
const featureHintScreenshotDirectory = process.env.WORSHIPSYNC_FEATURE_HINT_SCREENSHOT_DIR;
const virtualModules = new Map([
  ["\0home-launcher-menu", `import React from "react"; export default function HomeToolbarMenu(){return React.createElement("button", {"aria-label":"Open menu"}, "Menu");}`],
  ["\0home-launcher-user", `import React from "react"; export default function UserSection(){return React.createElement("div", null, "Account");}`],
  ["\0home-launcher-install", `export const useAppInstallChrome=()=>({installMenuItems:[],installHelpDialogs:null});`],
  ["\0home-launcher-hooks", `export { useSelector } from "react-redux";`],
  ["virtual:home-launcher-timezone", `export const useChurchServiceTimeZone=()=>({timeZone:"America/New_York",status:"ready",isConfigured:true,refreshIssue:null});`],
]);

const fixturePlugin = {
  name: "home-launcher-mobile-shell-fixture",
  enforce: "pre",
  resolveId(source, importer) {
    const file = importer?.replaceAll("\\", "/") ?? "";
    if (file.endsWith("/src/pages/Home.tsx")) {
      if (source === "../components/HomeToolbarMenu/HomeToolbarMenu") return "\0home-launcher-menu";
      if (source === "../containers/Toolbar/ToolbarElements/UserSection") return "\0home-launcher-user";
      if (source === "../hooks/useAppInstallChrome") return "\0home-launcher-install";
      if (source === "../hooks") return "\0home-launcher-hooks";
      if (source === "../context/churchServiceTimeZone") return "virtual:home-launcher-timezone";
    }
    if (file.endsWith("/src/pages/home/PersonalizedHomeDashboard.tsx") && source === "../../context/churchServiceTimeZone") {
      return "virtual:home-launcher-timezone";
    }
    if (file.endsWith("/src/components/AppPageShell/AppPageShell.tsx")) {
      if (source === "../HomeToolbarMenu/HomeToolbarMenu") return "\0home-launcher-menu";
      if (source === "../../containers/Toolbar/ToolbarElements/UserSection") return "\0home-launcher-user";
    }
    if (file.endsWith("/src/components/AppToolbar/AppToolbar.tsx")) {
      if (source === "../HomeToolbarMenu/HomeToolbarMenu") return "\0home-launcher-menu";
      if (source === "../../containers/Toolbar/ToolbarElements/UserSection") return "\0home-launcher-user";
    }
    if (file.endsWith("/src/components/AuthScreenMain.tsx") && source === "./HomeToolbarMenu/HomeToolbarMenu") {
      return "\0home-launcher-menu";
    }
    if (file.endsWith("/src/pages/AppEntry.tsx") && source === "../hooks/useAppInstallChrome") {
      return "\0home-launcher-install";
    }
    return null;
  },
  load(id) {
    return virtualModules.get(id) ?? null;
  },
};

let server;
let browser;
try {
  await build({
    configFile: false,
    root,
    logLevel: "error",
    plugins: [fixturePlugin, react()],
    resolve: { alias: { "@": resolve(root, "src") } },
    build: {
      outDir: outputDirectory,
      emptyOutDir: true,
      rollupOptions: { input: resolve(root, "e2e/home-launcher-entry.html") },
    },
  });
  server = await preview({
    configFile: false,
    root,
    build: { outDir: outputDirectory },
    preview: { host: "127.0.0.1", port: 3116, strictPort: true },
  });
  browser = await chromium.launch({ headless: true });

  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "http://127.0.0.1:3116" });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") console.error("[home launcher] browser console:", message.text()); });
  const startsAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const serviceDateParts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(startsAt));
  const serviceDateFields = Object.fromEntries(serviceDateParts.map(({ type, value }) => [type, value]));
  const serviceDate = `${serviceDateFields.year}-${serviceDateFields.month}-${serviceDateFields.day}`;
  await page.route("**/api/churches/home-launcher-smoke-church/service-plans", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ success: true, servicePlans: [{ planKey: `service-1@${serviceDate}`, serviceId: "service-1", date: serviceDate, name: "Sunday Worship", startsAt }] }),
  }));
  await page.route("**/api/churches/home-launcher-smoke-church/my-team-assignments**", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      success: true,
      serviceTimeZone: "America/New_York",
      member: { memberId: "volunteer-1", name: "Fixture Volunteer" },
      occurrences: [{
        occurrenceId: "assignment-1",
        name: "Sunday Worship",
        serviceIds: ["service-1"],
        date: serviceDate,
        startsAt,
        serving: [{ name: "Fixture Volunteer", isMe: true, scheduleId: "schedule-1", teamId: "band", teamName: "Band", positionId: "keys", positionName: "Keys", columnKey: "fixture-column", isPrimary: true, response: "pending" }],
        plan: null,
      }],
    }),
  }));

  const baseUrl = "http://127.0.0.1:3116/e2e/home-launcher-entry.html";
  await page.goto(`${baseUrl}#/home`);
  try {
    await page.getByRole("heading", { name: "Sunday Worship" }).waitFor({ timeout: 7000 });
  } catch (error) {
    console.error("[home launcher] rendered Home:", await page.locator("body").innerText());
    console.error("[home launcher] page errors:", pageErrors);
    throw error;
  }
  await page.getByRole("heading", { name: "What's happening" }).waitFor();
  const featureHint = page.getByRole("group", { name: "Make it yours" });
  await featureHint.waitFor();
  assert.ok(await featureHint.getByText(/mobile navigation/i).isVisible(), "phone hint should mention mobile navigation customization");
  if (featureHintScreenshotDirectory) {
    await mkdir(featureHintScreenshotDirectory, { recursive: true });
    await page.screenshot({ path: join(featureHintScreenshotDirectory, "home-feature-hint-mobile.png"), animations: "disabled" });
  }
  for (const width of [320, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    assert.ok(await featureHint.isVisible(), `the hint should remain visible at ${width}px`);
    const hintBounds = await featureHint.boundingBox();
    assert.ok(hintBounds && hintBounds.x >= 0 && hintBounds.x + hintBounds.width <= width,
      `the hint should remain within the ${width}px viewport: ${JSON.stringify(hintBounds)}`);
    if (width === 1440) {
      assert.ok(await featureHint.getByText("Personalize your home screen with the shortcuts and sections that matter to you.", { exact: true }).isVisible(), "desktop hint should retain the requested copy");
      assert.equal(await featureHint.getByText(/mobile navigation/i).isVisible(), false, "desktop hint should omit mobile-only guidance");
      if (featureHintScreenshotDirectory) {
        await page.screenshot({ path: join(featureHintScreenshotDirectory, "home-feature-hint-desktop.png"), animations: "disabled" });
      }
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const serviceCard = page.getByRole("heading", { name: "Sunday Worship" }).locator("xpath=ancestor::section");
  assert.equal(await page.getByRole("heading", { name: "Sunday Worship" }).count(), 1, "matching service and assignment information should share one card");
  assert.equal(await serviceCard.getByText("Keys").count(), 1);
  assert.equal(await page.getByText("Awaiting response").count(), 1);
  await page.getByRole("button", { name: "Accept Keys" }).waitFor();
  const defaultShortcuts = page.locator("section[aria-labelledby='home-quick-access-heading'] div.grid a");
  assert.deepEqual((await defaultShortcuts.allTextContents()).map((label) => label.trim()), [
    "Resources",
    "Administration",
    "Teams and Services",
    "Current Service Workspace",
    "Current Service Viewer",
    "My Schedule",
  ], "the six recommended destinations should appear in the requested order");

  const shortcutVisuals = await defaultShortcuts.evaluateAll((links) => links.map((link) => {
    const icon = link.querySelector("[data-testid='home-navigation-icon']");
    const glyph = icon?.querySelector("svg");
    const label = link.querySelector("span.min-w-0.flex-1");
    const iconBounds = icon?.getBoundingClientRect();
    const glyphBounds = glyph?.getBoundingClientRect();
    const labelBounds = label?.getBoundingClientRect();
    return {
      tileHeight: link.getBoundingClientRect().height,
      iconWidth: iconBounds?.width ?? 0,
      iconHeight: iconBounds?.height ?? 0,
      glyphWidth: glyphBounds?.width ?? 0,
      glyphHeight: glyphBounds?.height ?? 0,
      gap: Number.parseFloat(getComputedStyle(link).columnGap),
      labelGap: (labelBounds?.x ?? 0) - (iconBounds?.right ?? 0),
    };
  }));
  assert.ok(shortcutVisuals.every((item) => item.iconWidth === 32 && item.iconHeight === 32),
    `Quick access shortcuts should share 32px icon containers: ${JSON.stringify(shortcutVisuals)}`);
  assert.ok(shortcutVisuals.every((item) => item.glyphWidth === 20 && item.glyphHeight === 20),
    `Quick access Lucide and WorshipSync icons should share 20px glyph bounds: ${JSON.stringify(shortcutVisuals)}`);
  assert.ok(shortcutVisuals.every((item) => item.gap === 8 && item.labelGap === 8),
    `Quick access shortcuts should keep an 8px icon-label gap: ${JSON.stringify(shortcutVisuals)}`);
  assert.equal(new Set(shortcutVisuals.map((item) => item.tileHeight)).size, 1,
    `Quick access tiles in each grid row should share equal height: ${JSON.stringify(shortcutVisuals)}`);

  const responsiveWidths = [320, 375, 390, 768, 1024, 1280, 1440, 1920];
  for (const width of responsiveWidths) {
    await page.setViewportSize({ width, height: 844 });
    await page.getByTestId("home-content").waitFor();
    const measurements = await page.evaluate(() => {
      const nav = document.querySelector('[data-testid="primary-navigation"]');
      const links = [...(nav?.querySelectorAll("a") ?? [])].map((link) => {
        const bounds = link.getBoundingClientRect();
        const label = link.querySelector("[data-primary-navigation-label]");
        return {
          label: link.getAttribute("aria-label"),
          visibleLabel: label?.textContent?.trim(),
          labelWidth: label?.clientWidth ?? 0,
          labelScrollWidth: label?.scrollWidth ?? 0,
          width: bounds.width,
          height: bounds.height,
          right: bounds.right,
        };
      });
      return {
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        navHeight: nav?.getBoundingClientRect().height ?? 0,
        quickAccessColumns: getComputedStyle(document.querySelector("[data-testid='home-quick-access-grid']")).gridTemplateColumns.split(" ").length,
        happening: (() => { const rect = document.querySelector("section[aria-labelledby='home-happening-heading']")?.getBoundingClientRect(); return rect ? { x: rect.x, width: rect.width } : null; })(),
        serviceActions: Array.from(document.querySelectorAll("section[aria-labelledby='home-happening-heading'] a")).filter((button) => ["Open plan", "My assignment"].includes(button.textContent.trim())).map((button) => { const rect = button.getBoundingClientRect(); return { x: rect.x, width: rect.width, height: rect.height }; }),
        active: nav?.querySelector('[aria-current="page"]')?.textContent?.trim(),
        links,
      };
    });
    assert.equal(measurements.documentWidth, width, `Home should not overflow at ${width}px`);
    if (width < 1024) {
      assert.equal(measurements.active, "Home", `Home should be selected at ${width}px`);
      assert.equal(measurements.links.length, 5, `authorized mobile navigation should have five destinations at ${width}px`);
      assert.ok(measurements.links.every((link) => link.height >= 44 && link.right <= width + 1), `navigation targets should fit and remain touch-sized at ${width}px`);
      const scheduleLabel = measurements.links.find((link) => link.label === "My Schedule");
      assert.equal(scheduleLabel?.visibleLabel, "My Schedule", `My Schedule should remain fully labeled at ${width}px`);
      assert.ok(scheduleLabel && scheduleLabel.labelScrollWidth <= scheduleLabel.labelWidth, `My Schedule should not be clipped at ${width}px`);
      assert.ok(measurements.navHeight >= 64, "the navigation bar should include comfortable controls and safe-area space");
    } else {
      assert.equal(measurements.navHeight, 0, `desktop should not render the compact navigation at ${width}px`);
      assert.ok(await page.getByRole("link", { name: "All tools" }).isVisible());
      assert.ok(measurements.quickAccessColumns >= 3 && measurements.quickAccessColumns <= 4, `Quick access should use balanced desktop columns at ${width}px`);
      assert.equal(await page.getByRole("heading", { name: "Management" }).count(), 0, "Home should not render the full tool directory");
      assert.ok(measurements.happening, `What's happening should fill the dashboard content area at ${width}px`);
      const maxServiceActionHeight = width === 1024 ? 44 : 40;
      assert.ok(measurements.serviceActions.every((button) => button.height >= 30 && button.height <= maxServiceActionHeight && button.width < 180), `desktop service actions should remain compact at ${width}px: ${JSON.stringify(measurements.serviceActions)}`);
    }
    if (screenshotDirectory) {
      await mkdir(screenshotDirectory, { recursive: true });
      await page.screenshot({ path: join(screenshotDirectory, `home-${width}x844.png`), animations: "disabled" });
    }
    console.log(`[home launcher] inspected unified Home at ${width}x844`);
  }

  await page.getByRole("link", { name: "All tools" }).click();
  await screenlessWait(page, "All tools");
  await page.getByRole("heading", { name: "Management" }).waitFor();
  assert.ok(await page.getByRole("link", { name: /^Home$/ }).isVisible(), "desktop directory should provide a direct return to Home");
  assert.equal(await page.getByRole("heading", { name: "All tools" }).count(), 1, "the directory should use its own page title");
  if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, "all-tools-1440x844.png"), animations: "disabled" });
  await page.getByRole("link", { name: /^Home$/ }).click();
  await page.getByTestId("home-quick-access").waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Customize" }).click();
  const shortcutDialog = page.getByRole("dialog", { name: "Customize Home" });
  const selectedShortcutRows = shortcutDialog.locator("section[aria-labelledby='home-shortcuts-selected-heading'] li");
  const measureAvailableRows = () => shortcutDialog.locator("section[aria-labelledby='home-shortcuts-available-heading'] li").evaluateAll((rows) => rows.map((row) => {
    const content = row.querySelector(".min-w-0.flex-1");
    const description = content?.children[1];
    const action = row.querySelector("button");
    const contentBounds = content?.getBoundingClientRect();
    const descriptionBounds = description?.getBoundingClientRect();
    const actionBounds = action?.getBoundingClientRect();
    const rowBounds = row.getBoundingClientRect();
    return {
      hasDescription: Boolean(description?.textContent?.trim()),
      contentRight: contentBounds?.right ?? 0,
      descriptionHeight: descriptionBounds?.height ?? 0,
      descriptionBottom: descriptionBounds?.bottom ?? 0,
      actionLeft: actionBounds?.left ?? 0,
      rowBottom: rowBounds.bottom,
      contentWidth: content?.clientWidth ?? 0,
      contentScrollWidth: content?.scrollWidth ?? 0,
    };
  }));
  for (const width of [320, 375, 390, 440, 768, 1024, 1440, 1920]) {
    await page.setViewportSize({ width, height: 844 });
    await shortcutDialog.getByRole("tab", { name: "Mobile navigation" }).click();
    const preview = shortcutDialog.locator("[aria-labelledby='home-mobile-navigation-preview-heading'] > div");
    assert.equal(await preview.locator("[data-primary-navigation-label]").count(), await preview.locator(":scope > div").count(), `preview should render a label for every destination at ${width}px`);
    const dialogMetrics = await shortcutDialog.evaluate((dialog) => ({
      left: dialog.getBoundingClientRect().left,
      right: dialog.getBoundingClientRect().right,
      viewportWidth: window.innerWidth,
      previewWidth: dialog.querySelector("[aria-labelledby='home-mobile-navigation-preview-heading'] > div")?.getBoundingClientRect().width ?? 0,
    }));
    assert.ok(dialogMetrics.left >= 0 && dialogMetrics.right <= dialogMetrics.viewportWidth, `dialog should stay inside the viewport at ${width}px`);
    assert.ok(dialogMetrics.previewWidth > 0, `preview should remain visible at ${width}px`);
    const navigationRows = await measureAvailableRows();
    assert.ok(navigationRows.length > 0 && navigationRows.every((row) => row.hasDescription), `mobile navigation tools should show descriptions at ${width}px`);
    assert.ok(navigationRows.every((row) => row.contentRight <= row.actionLeft + 1), `mobile navigation descriptions should not overlap action buttons at ${width}px`);
    assert.ok(navigationRows.every((row) => row.descriptionBottom <= row.rowBottom && row.contentScrollWidth <= row.contentWidth + 1), `mobile navigation rows should wrap descriptions and grow naturally at ${width}px`);
    if (width === 375) assert.ok(navigationRows.some((row) => row.descriptionHeight > 20), "mobile navigation should naturally wrap longer descriptions at 375px");
    if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, `home-customize-${width}x844-navigation.png`), animations: "disabled" });
    if (screenshotDirectory && [390, 1440].includes(width)) {
      const suffix = width === 390 ? "mobile" : "desktop";
      await page.screenshot({ path: join(screenshotDirectory, `home-customize-${suffix}-navigation.png`), animations: "disabled" });
    }
    await shortcutDialog.getByRole("tab", { name: "Quick access" }).click();
    const quickRows = await measureAvailableRows();
    assert.ok(quickRows.length > 0 && quickRows.every((row) => row.hasDescription), `Quick access tools should show descriptions at ${width}px`);
    assert.ok(quickRows.every((row) => row.contentRight <= row.actionLeft + 1), `Quick access descriptions should not overlap action buttons at ${width}px`);
    assert.ok(quickRows.every((row) => row.descriptionBottom <= row.rowBottom && row.contentScrollWidth <= row.contentWidth + 1), `Quick access rows should wrap descriptions and grow naturally at ${width}px`);
    if (width === 375) assert.ok(quickRows.some((row) => row.descriptionHeight > 20), "Quick access should naturally wrap longer descriptions at 375px");
    if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, `home-customize-${width}x844-quick.png`), animations: "disabled" });
    if (screenshotDirectory && [390, 1440].includes(width)) {
      const suffix = width === 390 ? "mobile" : "desktop";
      await page.screenshot({ path: join(screenshotDirectory, `home-customize-${suffix}-quick.png`), animations: "disabled" });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await shortcutDialog.getByRole("tab", { name: "Quick access" }).click();
  await shortcutDialog.getByRole("button", { name: "Reorder Current Service Workspace" }).focus();
  await page.keyboard.press("ArrowDown");
  const reorderedShortcutText = (await selectedShortcutRows.allTextContents()).join(" ");
  if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, "home-customize-390x844.png"), animations: "disabled" });
  assert.ok(reorderedShortcutText.indexOf("Current Service Viewer") < reorderedShortcutText.indexOf("Current Service Workspace"), "keyboard sorting should reorder selected shortcuts");
  await shortcutDialog.getByRole("button", { name: "Add Song Library" }).click();
  await shortcutDialog.getByRole("button", { name: "Add More" }).click();
  await shortcutDialog.getByRole("button", { name: "Save" }).click();
  const quickAccess = page.locator("section[aria-labelledby='home-quick-access-heading']");
  assert.equal(await quickAccess.getByRole("link", { name: /^Song Library/ }).count(), 1, "an explicitly selected primary destination should appear in Quick access");
  assert.equal(await quickAccess.getByRole("link", { name: /^More/ }).count(), 1, "an explicitly selected primary destination should appear in Quick access");
  assert.equal(await quickAccess.locator("div.grid a").count(), 8, "Quick access should support eight selected destinations");
  await page.setViewportSize({ width: 1440, height: 900 });
  const eightShortcutMetrics = await page.getByTestId("home-quick-access-grid").evaluate((grid) => {
    const bounds = Array.from(grid.querySelectorAll(":scope > a"), (tile) => tile.getBoundingClientRect());
    return {
      columns: getComputedStyle(grid).gridTemplateColumns.split(" ").length,
      heights: bounds.map((rect) => rect.height),
      y: bounds.map((rect) => rect.y),
    };
  });
  assert.equal(eightShortcutMetrics.columns, 4, "eight desktop shortcuts should form four balanced columns");
  assert.ok(eightShortcutMetrics.heights.every((height) => height >= 40 && height <= 52), "ordinary desktop shortcut tiles should stay compact");
  assert.ok(eightShortcutMetrics.y.slice(0, 4).every((y) => y === eightShortcutMetrics.y[0]) && eightShortcutMetrics.y.slice(4).every((y) => y === eightShortcutMetrics.y[4]), "eight shortcuts should use two balanced rows");
  await page.setViewportSize({ width: 390, height: 844 });

  await page.getByRole("button", { name: "Customize" }).click();
  const navigationDialog = page.getByRole("dialog", { name: "Customize Home" });
  await navigationDialog.getByRole("tab", { name: "Mobile navigation" }).click();
  const navigationPreviewLabels = () => navigationDialog.locator("[aria-labelledby='home-mobile-navigation-preview-heading'] [data-primary-navigation-label]").allTextContents();
  const selectedDestinations = navigationDialog.getByRole("region", { name: "Selected destinations" });
  assert.ok(await navigationDialog.getByText('Shown as “Services”').count() >= 1, "full destination names should show their actual mobile label");
  assert.ok(await navigationDialog.getByText('Shown as “Songs”').count() >= 1, "shortened labels should be shown below destination names");
  assert.equal(await navigationDialog.getByText('Shown as “My Schedule”').count(), 0, "identical full and mobile labels should omit the secondary line");
  await selectedDestinations.getByRole("button", { name: "Remove Service Plans" }).click();
  assert.deepEqual(await navigationPreviewLabels(), ["Home", "Songs", "My Schedule", "More"], "removing a destination should immediately update the preview");
  await selectedDestinations.getByRole("button", { name: "Remove My Schedule" }).click();
  await navigationDialog.getByRole("button", { name: "Add Text Master" }).click();
  assert.deepEqual(await navigationPreviewLabels(), ["Home", "Songs", "Text Master", "More"], "adding a destination should immediately update the preview in draft order");
  await selectedDestinations.getByRole("button", { name: "Reorder Song Library" }).focus();
  await page.keyboard.press("ArrowDown");
  assert.deepEqual(await navigationPreviewLabels(), ["Home", "Text Master", "Songs", "More"], "reordering destinations should immediately update the preview");
  await page.keyboard.press("ArrowUp");
  assert.deepEqual(await navigationPreviewLabels(), ["Home", "Songs", "Text Master", "More"], "keyboard reordering should restore the draft order");
  if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, "home-customize-mobile-navigation-draft.png"), animations: "disabled" });
  if (screenshotDirectory) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: join(screenshotDirectory, "home-customize-desktop-navigation-draft.png"), animations: "disabled" });
    await page.setViewportSize({ width: 390, height: 844 });
  }
  await navigationDialog.getByRole("button", { name: "Save" }).click();
  assert.deepEqual((await page.getByTestId("primary-navigation").locator("a").allTextContents()).map((label) => label.trim()), ["Home", "Songs", "Text Master", "More"], "custom navigation should allow fewer than three custom destinations");
  assert.equal(await quickAccess.getByRole("link", { name: /^More/ }).count(), 1, "bottom navigation edits should not change Quick access");
  if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, "home-custom-navigation-390x844.png"), animations: "disabled" });

  await page.reload();
  await page.getByTestId("home-content").waitFor();
  assert.deepEqual((await page.getByTestId("primary-navigation").locator("a").allTextContents()).map((label) => label.trim()), ["Home", "Songs", "Text Master", "More"], "custom navigation should persist for the same local owner");
  await page.getByRole("button", { name: "Customize" }).click();
  const cancelNavigationDialog = page.getByRole("dialog", { name: "Customize Home" });
  await cancelNavigationDialog.getByRole("tab", { name: "Mobile navigation" }).click();
  const cancelSelectedDestinations = cancelNavigationDialog.getByRole("region", { name: "Selected destinations" });
  await cancelSelectedDestinations.getByRole("button", { name: "Remove Song Library" }).click();
  await cancelNavigationDialog.getByRole("button", { name: "Cancel" }).click();
  assert.deepEqual((await page.getByTestId("primary-navigation").locator("a").allTextContents()).map((label) => label.trim()), ["Home", "Songs", "Text Master", "More"], "cancelling navigation edits should leave the saved bar unchanged");

  await page.getByRole("button", { name: "Customize" }).click();
  const emptyNavigationDialog = page.getByRole("dialog", { name: "Customize Home" });
  await emptyNavigationDialog.getByRole("tab", { name: "Mobile navigation" }).click();
  const emptySelectedDestinations = emptyNavigationDialog.getByRole("region", { name: "Selected destinations" });
  await emptySelectedDestinations.getByRole("button", { name: "Remove Song Library" }).click();
  await emptySelectedDestinations.getByRole("button", { name: "Remove Text Master" }).click();
  await emptyNavigationDialog.getByRole("button", { name: "Save" }).click();
  assert.deepEqual((await page.getByTestId("primary-navigation").locator("a").allTextContents()).map((label) => label.trim()), ["Home", "More"], "an intentionally empty middle selection should keep the fixed destinations");
  await page.reload();
  await page.getByTestId("home-content").waitFor();
  assert.deepEqual((await page.getByTestId("primary-navigation").locator("a").allTextContents()).map((label) => label.trim()), ["Home", "More"], "an empty navigation selection should persist");

  await page.getByRole("button", { name: "Customize" }).click();
  const restoreNavigationDialog = page.getByRole("dialog", { name: "Customize Home" });
  await restoreNavigationDialog.getByRole("tab", { name: "Mobile navigation" }).click();
  await restoreNavigationDialog.getByRole("button", { name: "Restore defaults" }).click();
  assert.deepEqual(await restoreNavigationDialog.locator("[aria-labelledby='home-mobile-navigation-preview-heading'] [data-primary-navigation-label]").allTextContents(), ["Home", "Services", "Songs", "My Schedule", "More"], "restoring recommended defaults should immediately update the preview");
  await restoreNavigationDialog.getByRole("button", { name: "Save" }).click();
  assert.deepEqual((await page.getByTestId("primary-navigation").locator("a").allTextContents()).map((label) => label.trim()), ["Home", "Services", "Songs", "My Schedule", "More"]);
  await page.setViewportSize({ width: 390, height: 500 });
  const lastAssignmentAction = page.getByRole("button", { name: "Accept Keys" });
  await lastAssignmentAction.scrollIntoViewIfNeeded();
  const scrollMetrics = await page.evaluate(() => {
    const scrollArea = document.querySelector("[data-testid='home-content']");
    const lastTask = document.querySelector("section[aria-labelledby='home-happening-heading'] button[aria-label='Accept Keys']");
    const navigation = document.querySelector("[data-testid='primary-navigation']");
    return {
      scrollTop: scrollArea?.scrollTop ?? 0,
      scrollHeight: scrollArea?.scrollHeight ?? 0,
      clientHeight: scrollArea?.clientHeight ?? 0,
      lastTaskBottom: lastTask?.getBoundingClientRect().bottom ?? 0,
      navigationTop: navigation?.getBoundingClientRect().top ?? 0,
      pageScrollTop: document.querySelector("main")?.scrollTop ?? 0,
    };
  });
  assert.ok(scrollMetrics.scrollHeight > scrollMetrics.clientHeight, "the Home content region should own scrolling when dashboard content exceeds the viewport");
  assert.ok(scrollMetrics.scrollTop > 0, `the last shortcut should scroll inside Home: ${JSON.stringify(scrollMetrics)}`);
  assert.ok(scrollMetrics.lastTaskBottom <= scrollMetrics.navigationTop + 1, "assignment actions should scroll fully above bottom navigation");
  assert.equal(scrollMetrics.pageScrollTop, 0, "compact Home should scroll inside its content region");
  if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, "home-shortcut-overflow-390x500.png"), animations: "disabled" });
  await page.reload();
  await page.getByTestId("home-content").waitFor();
  assert.equal(await page.locator("section[aria-labelledby='home-quick-access-heading']").getByRole("link", { name: /^Song Library/ }).count(), 1, "saved shortcuts should persist for the same local owner");
  assert.equal(await page.locator("section[aria-labelledby='home-quick-access-heading'] div.grid a").count(), 8);
  await page.getByRole("button", { name: "Customize" }).click();
  const restoreDialog = page.getByRole("dialog", { name: "Customize Home" });
  await restoreDialog.getByRole("button", { name: "Restore defaults" }).click();
  await restoreDialog.getByRole("button", { name: "Save" }).click();
  assert.equal(await page.locator("section[aria-labelledby='home-quick-access-heading']").getByRole("link", { name: /^Song Library/ }).count(), 0, "restoring defaults should remove the explicit primary destination");

  await page.getByRole("link", { name: "Open plan" }).click();
  await page.getByTestId("fixture-plans").waitFor();
  assert.equal(await page.getByTestId("opened-service-plan").textContent(), `service-1@${serviceDate}`, "Home should open the specific upcoming service plan");
  await page.goBack();
  await page.getByRole("heading", { name: "Sunday Worship" }).waitFor();

  await page.getByRole("link", { name: "Song Library" }).click();
  await page.getByTestId("fixture-songs").waitFor();
  assert.equal(await page.getByRole("link", { name: "Song Library" }).getAttribute("aria-current"), "page");
  await page.getByRole("link", { name: "My Schedule" }).click();
  await page.getByTestId("fixture-schedule").waitFor();
  assert.equal(await page.getByRole("link", { name: "My Schedule" }).getAttribute("aria-current"), "page");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("link", { name: "More" }).click();
  await screenlessWait(page, "All tools");
  await page.getByRole("heading", { name: "Controllers" }).waitFor();
  await page.getByRole("heading", { name: "Personal and service tools" }).waitFor();
  assert.ok(await page.getByRole("link", { name: /Current Service Viewer/ }).count() === 1);
  assert.ok(await page.getByRole("link", { name: /Current Service Workspace/ }).count() === 1);
  for (const label of ["Text Master", "Overlays", "Lobby Screens", "Credits Editor", "Board moderation", "My Teams", "Teams and Services", "Resources", "Administration", "Support", "Privacy policy", "Terms of service"]) {
    assert.equal(await page.getByRole("link", { name: new RegExp(label, "i") }).count(), 1, `More should expose ${label} for the admin fixture`);
  }
  assert.equal(await page.getByRole("link", { name: "More" }).getAttribute("aria-current"), "page");
  if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, "more-390x844.png"), animations: "disabled" });
  const displayOutputsButton = page.getByRole("button", { name: /Display outputs/ });
  await displayOutputsButton.scrollIntoViewIfNeeded();
  const displayOutputsHeight = () => displayOutputsButton.evaluate((element) => element.getBoundingClientRect().height);
  assert.ok((await displayOutputsHeight()) >= 44, "Display outputs meets the 44px mobile touch target");
  await page.setViewportSize({ width: 767, height: 844 });
  assert.ok((await displayOutputsHeight()) >= 44, "Display outputs keeps its mobile target below the md breakpoint");
  await page.setViewportSize({ width: 768, height: 844 });
  assert.equal(await displayOutputsHeight(), 32, "Display outputs is 32px at the md breakpoint");
  await page.setViewportSize({ width: 1280, height: 844 });
  assert.equal(await displayOutputsHeight(), 32, "Display outputs is 32px on desktop");
  const displayOutputsTransition = await displayOutputsButton.evaluate((element) => getComputedStyle(element).transitionProperty);
  assert.doesNotMatch(displayOutputsTransition, /(^|,\s*)(all|height|min-height)/, "the control does not animate its dimensions across breakpoints");
  await page.setViewportSize({ width: 390, height: 844 });
  await displayOutputsButton.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await displayOutputsButton.evaluate((element) => element.matches(":focus-visible")), true, "keyboard focus remains visible on Display outputs");
  await page.keyboard.press("Enter");
  assert.equal(await displayOutputsButton.getAttribute("aria-expanded"), "true", "keyboard activation expands Display outputs");
  console.log("[home launcher] verified Display outputs: 44px below md, 32px at and above md, visible keyboard focus, and keyboard expansion");
  await page.getByRole("heading", { name: "Fullscreen in the browser" }).waitFor();
  if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, "more-390x844-bottom.png"), animations: "disabled" });
  const copyOutputLink = page.getByRole("button", { name: "Copy Sanctuary browser source link" });
  assert.equal(await copyOutputLink.count(), 1, "More should provide a copy action for an enabled output");
  await copyOutputLink.click();
  await page.getByRole("button", { name: "Copied Sanctuary browser source link" }).waitFor();
  await page.goBack();
  await page.getByTestId("fixture-schedule").waitFor();

  for (const [width, height, name] of [[844, 390, "home-landscape-844x390.png"], [390, 500, "home-short-390x500.png"]]) {
    await page.goto(`${baseUrl}#/home`);
    await page.setViewportSize({ width, height });
    await page.getByTestId("home-content").waitFor();
    assert.ok(await page.getByTestId("primary-navigation").isVisible(), `bottom navigation should remain visible at ${width}x${height}`);
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= width, `Home should not overflow at ${width}x${height}`);
    if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, name), animations: "disabled" });
  }

  await page.goto(`${baseUrl}?mode=volunteer#/home`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("home-content").waitFor();
  const volunteerNavLabels = await page.getByTestId("primary-navigation").locator("a").allTextContents();
  assert.deepEqual(volunteerNavLabels.map((label) => label.trim()), ["Home", "My Schedule", "More"], "restricted volunteers should see only permitted primary destinations");
  assert.equal(await page.getByRole("link", { name: "Songs" }).count(), 0, "route authorization remains authoritative for Song Library visibility");
  assert.equal(await page.getByRole("link", { name: "Plans" }).count(), 0);
  if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, "home-volunteer-390x844.png"), animations: "disabled" });

  await page.goto(`${baseUrl}?mode=entry#/`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("heading", { name: "Keep every part of worship in sync" }).waitFor();
  assert.ok(await page.getByRole("img", { name: "WorshipSync" }).count() === 1);
  assert.ok(await page.getByRole("link", { name: "Sign in" }).isVisible());
  assert.ok(await page.getByRole("button", { name: "Explore the demo" }).isVisible());
  if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, "entry-390x844.png"), animations: "disabled" });
  await page.getByRole("link", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Sign in" }).waitFor();
  await page.getByRole("textbox", { name: "Email" }).waitFor();
  await page.getByRole("textbox", { name: "Password:" }).waitFor();
  if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, "sign-in-390x844.png"), animations: "disabled" });
  await page.goBack();
  await page.getByRole("button", { name: "Explore the demo" }).waitFor();
  await page.getByRole("button", { name: "Explore the demo" }).click();
  await page.getByTestId("home-content").waitFor();
  assert.deepEqual((await page.getByTestId("primary-navigation").locator("a").allTextContents()).map((label) => label.trim()), ["Home", "Songs", "More"]);
  if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, "home-guest-390x844.png"), animations: "disabled" });

  await page.goto(`${baseUrl}#/home`);
  for (const width of [1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByTestId("home-content").waitFor();
    assert.ok(await page.getByRole("link", { name: "All tools" }).isVisible());
    assert.equal(await page.getByRole("heading", { name: "Management" }).count(), 0, "desktop Home should not include the full directory");
    assert.equal(await page.getByTestId("home-quick-access").count(), 1, "desktop Home should keep the same single personalized dashboard");
    assert.equal(await page.getByTestId("primary-navigation").isVisible(), false, "desktop navigation should remain unchanged");
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= width, `desktop Home should not overflow at ${width}px`);
    if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, `home-${width}x900.png`), animations: "disabled" });
  }

  const delayedContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const delayedPage = await delayedContext.newPage();
  const delayedPageErrors = [];
  delayedPage.on("pageerror", (error) => delayedPageErrors.push(error.message));
  const delayedPlanGate = deferred();
  const delayedAssignmentGate = deferred();
  const delayedPlanStarted = deferred();
  const delayedAssignmentsStarted = deferred();
  await delayedContext.addInitScript(() => {
    const key = `worshipsync.home-shortcuts.v1:${encodeURIComponent(JSON.stringify(["home-launcher-smoke-church", "account:fixture-admin"]))}`;
    localStorage.setItem(key, JSON.stringify({
      version: 2,
      selectedIds: ["controller:presentation", "resources", "my-schedule"],
      navigationIds: ["controller:presentation", "my-schedule"],
    }));
  });
  await delayedPage.route("**/api/churches/home-launcher-smoke-church/service-plans", async (route) => {
    delayedPlanStarted.resolve();
    await delayedPlanGate.promise;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ success: true, servicePlans: [{ planKey: `service-1@${serviceDate}`, serviceId: "service-1", date: serviceDate, name: "Sunday Worship", startsAt }] }),
    });
  });
  await delayedPage.route("**/api/churches/home-launcher-smoke-church/my-team-assignments**", async (route) => {
    delayedAssignmentsStarted.resolve();
    await delayedAssignmentGate.promise;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        serviceTimeZone: "America/New_York",
        member: { memberId: "volunteer-1", name: "Fixture Volunteer" },
        occurrences: [{
          occurrenceId: `service-1@${startsAt}`,
          name: "Sunday Worship",
          serviceIds: ["service-1"],
          date: serviceDate,
          startsAt,
          serving: [{ name: "Fixture Volunteer", isMe: true, scheduleId: "schedule-1", teamId: "band", teamName: "Band", positionId: "keys", positionName: "Keys", columnKey: "fixture-column", isPrimary: true, response: "pending" }],
          plan: null,
        }],
      }),
    });
  });
  await delayedPage.goto(`${baseUrl}?delayRegistry=1#/home`);
  await Promise.all([delayedPlanStarted.promise, delayedAssignmentsStarted.promise]);
  await delayedPage.getByRole("heading", { name: "Sunday Worship" }).waitFor();
  await delayedPage.getByText("Checking plan details…").waitFor();
  await delayedPage.getByRole("status", { name: "Loading assignment information" }).waitFor();
  await delayedPage.getByRole("status", { name: "Loading saved destination" }).waitFor();
  await delayedPage.locator('[data-shortcut-id="controller:presentation"]').waitFor();
  await delayedPage.getByRole("link", { name: "Resources" }).waitFor();

  const measureQuickAccess = () => delayedPage.evaluate(() => {
    const quickAccess = document.querySelector("[data-testid='home-quick-access']");
    const bounds = (id) => {
      const element = document.querySelector(`[data-shortcut-id='${id}']`);
      const rect = element?.getBoundingClientRect();
      return rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null;
    };
    const quickRect = quickAccess?.getBoundingClientRect();
    const navigation = document.querySelector("[data-testid='primary-navigation']");
    return {
      section: quickRect ? { x: quickRect.x, y: quickRect.y, width: quickRect.width, height: quickRect.height } : null,
      resources: bounds("resources"),
      schedule: bounds("my-schedule"),
      navigationTracks: navigation ? getComputedStyle(navigation).gridTemplateColumns : null,
      happening: (() => { const rect = document.querySelector("section[aria-labelledby='home-happening-heading']")?.getBoundingClientRect(); return rect ? { x: rect.x, width: rect.width } : null; })(),
    };
  });
  const beforeDashboardResponses = await measureQuickAccess();
  assert.ok(beforeDashboardResponses.section, "Quick access should render while service and assignment requests are pending");
  if (screenshotDirectory) {
    await mkdir(screenshotDirectory, { recursive: true });
    await delayedPage.screenshot({ path: join(screenshotDirectory, "home-delayed-390x844-before.png"), animations: "disabled" });
  }

  await delayedPage.locator('[data-shortcut-id="controller:presentation"][href]').waitFor();
  await delayedPage.getByTestId("primary-navigation").getByRole("link", { name: "Text Master" }).waitFor();
  const afterControllerRegistry = await measureQuickAccess();
  assert.deepEqual(afterControllerRegistry.section, beforeDashboardResponses.section, "controller entries should not resize Quick access");
  assert.deepEqual(afterControllerRegistry.resources, beforeDashboardResponses.resources, "the saved Resources shortcut should not move when the controller registry loads");
  assert.deepEqual(afterControllerRegistry.schedule, beforeDashboardResponses.schedule, "the saved My Schedule shortcut should not move when the controller registry loads");
  assert.equal(afterControllerRegistry.navigationTracks, beforeDashboardResponses.navigationTracks, "a saved controller destination should keep its navigation slot while the registry loads");

  delayedPlanGate.resolve();
  await delayedPage.getByRole("link", { name: "Open plan" }).waitFor();
  const afterPlanResponse = await measureQuickAccess();
  assert.deepEqual(afterPlanResponse.section, beforeDashboardResponses.section, "plan details should not move Quick access");
  delayedAssignmentGate.resolve();
  await delayedPage.getByRole("button", { name: "Accept Keys" }).waitFor();
  const afterDashboardResponses = await measureQuickAccess();
  assert.deepEqual(afterDashboardResponses.section, beforeDashboardResponses.section, "service and assignment cards should not move Quick access");
  assert.deepEqual(afterDashboardResponses.resources, beforeDashboardResponses.resources, "dashboard responses should not move the customized Resources shortcut");
  assert.deepEqual(afterDashboardResponses.schedule, beforeDashboardResponses.schedule, "dashboard responses should not move the customized My Schedule shortcut");
  assert.deepEqual(afterDashboardResponses.happening, beforeDashboardResponses.happening, "assignment loading should not change the What's happening card width or position");
  assert.equal(await delayedPage.getByRole("heading", { name: "Sunday Worship" }).count(), 1, "matching service and assignment details should remain combined");
  if (screenshotDirectory) await delayedPage.screenshot({ path: join(screenshotDirectory, "home-delayed-390x844-after.png"), animations: "disabled" });
  assert.deepEqual(delayedPageErrors, [], "delayed Home data should not report browser errors");
  await delayedContext.close();

  const actionContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const actionPage = await actionContext.newPage();
  const actionPageErrors = [];
  actionPage.on("pageerror", (error) => actionPageErrors.push(error.message));
  await actionContext.addInitScript(() => {
    const key = `worshipsync.home-shortcuts.v1:${encodeURIComponent(JSON.stringify(["home-launcher-smoke-church", "account:fixture-admin"]))}`;
    localStorage.setItem(key, JSON.stringify({ version: 1, selectedIds: ["my-schedule"] }));
  });
  await actionPage.route("**/api/churches/home-launcher-smoke-church/service-plans", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ success: true, servicePlans: [] }),
  }));
  await actionPage.route("**/api/churches/home-launcher-smoke-church/my-team-assignments", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ success: true, serviceTimeZone: "America/New_York", member: { memberId: "volunteer-1", name: "Fixture Volunteer" }, occurrences: [] }),
  }));
  await actionPage.goto(`${baseUrl}#/home`);
  await actionPage.getByTestId("home-quick-access-grid").getByRole("link", { name: "My Schedule" }).waitFor();
  const actionLink = actionPage.locator('[data-shortcut-id="my-schedule"]');
  const beforeActivationBounds = await actionLink.boundingBox();
  await actionPage.evaluate(() => {
    window.__pendingNavigationFrames = [];
    window.__pendingFrameCount = 0;
    window.__pendingPushStateCount = 0;
    const originalPushState = window.history.pushState.bind(window.history);
    window.history.pushState = ((...args) => {
      window.__pendingPushStateCount += 1;
      return originalPushState(...args);
    });
    window.requestAnimationFrame = (callback) => {
      window.__pendingNavigationFrames.push(callback);
      window.__pendingFrameCount += 1;
      return window.__pendingFrameCount;
    };
    window.cancelAnimationFrame = () => {};
  });
  await actionLink.click();
  assert.equal(await actionLink.getAttribute("aria-busy"), "true", "the activated shortcut should announce pending navigation immediately");
  assert.match(await actionLink.locator("[role='status']").textContent(), /Opening My Schedule/);
  await actionLink.click({ force: true });
  assert.equal(await actionPage.evaluate(() => window.__pendingFrameCount), 1, "repeated activation should schedule one navigation");
  assert.deepEqual(await actionLink.boundingBox(), beforeActivationBounds, "pending feedback should preserve shortcut dimensions");
  await actionPage.evaluate(() => {
    const scheduledFrame = window.__pendingNavigationFrames.shift();
    scheduledFrame?.(performance.now());
  });
  await actionPage.getByTestId("fixture-schedule").waitFor();
  assert.equal(await actionPage.evaluate(() => window.location.hash), "#/my-schedule");
  assert.equal(await actionPage.evaluate(() => window.__pendingPushStateCount), 1, "repeated activation should create one history entry");
  assert.deepEqual(actionPageErrors, [], "pending Home navigation should not report browser errors");
  assert.deepEqual(pageErrors, [], "the responsive Home and More fixture should not report browser errors");
  await actionContext.close();

  assert.deepEqual(pageErrors, [], "the responsive Home and More fixture should not report browser errors");
  console.log("PASS responsive Home, More, onboarding, route selection, and viewport checks");

  await context.close();
} finally {
  await browser?.close();
  await server?.close();
  await rm(buildDirectory, { recursive: true, force: true });
}

async function screenlessWait(page, label) {
  await page.getByRole("heading", { name: label }).waitFor();
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}
