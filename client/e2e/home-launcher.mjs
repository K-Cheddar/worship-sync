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
    if (file.endsWith("/src/components/AppPageShell/AppPageShell.tsx")) {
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

  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "http://127.0.0.1:3116" });
  const page = await context.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  const futureStart = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const localDate = `${futureStart.getFullYear()}-${String(futureStart.getMonth() + 1).padStart(2, "0")}-${String(futureStart.getDate()).padStart(2, "0")}`;
  const startsAt = futureStart.toISOString();
  await page.route("**/api/churches/home-launcher-smoke-church/service-plans", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ success: true, servicePlans: [{ planKey: `service-1@${localDate}`, serviceId: "service-1", date: localDate, name: "Sunday Worship", startsAt }] }),
  }));
  await page.route("**/api/churches/home-launcher-smoke-church/my-team-assignments", (route) => route.fulfill({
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
        date: localDate,
        startsAt,
        serving: [{ name: "Fixture Volunteer", isMe: true, scheduleId: "schedule-1", teamId: "band", teamName: "Band", positionId: "keys", positionName: "Keys", columnKey: "fixture-column", isPrimary: true }],
        plan: null,
      }],
    }),
  }));

  const baseUrl = "http://127.0.0.1:3116/e2e/home-launcher-entry.html";
  await page.goto(`${baseUrl}#/home`);
  await page.getByRole("heading", { name: "Upcoming service" }).waitFor();
  await page.getByRole("heading", { name: "My next assignment" }).waitFor();
  assert.equal(await page.getByText("Sunday Worship").count(), 2, "the upcoming service and personal assignment summaries should both use authorized fixture data");
  assert.equal(await page.getByText("Keys").count(), 1);

  const mobileWidths = [320, 360, 390, 430, 768];
  for (const width of mobileWidths) {
    await page.setViewportSize({ width, height: 844 });
    await page.getByTestId("home-mobile").waitFor();
    const measurements = await page.evaluate(() => {
      const nav = document.querySelector('[data-testid="primary-navigation"]');
      const links = [...(nav?.querySelectorAll("a") ?? [])].map((link) => {
        const bounds = link.getBoundingClientRect();
        return { label: link.textContent?.trim(), width: bounds.width, height: bounds.height, right: bounds.right };
      });
      return {
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        navHeight: nav?.getBoundingClientRect().height ?? 0,
        active: nav?.querySelector('[aria-current="page"]')?.textContent?.trim(),
        links,
      };
    });
    assert.equal(measurements.documentWidth, width, `Home should not overflow at ${width}px`);
    assert.equal(measurements.active, "Home", `Home should be selected at ${width}px`);
    assert.equal(measurements.links.length, 5, `authorized mobile navigation should have five destinations at ${width}px`);
    assert.ok(measurements.links.every((link) => link.height >= 44 && link.right <= width + 1), `navigation targets should fit and remain touch-sized at ${width}px`);
    assert.ok(measurements.navHeight >= 64, "the navigation bar should include comfortable controls and safe-area space");
    if (screenshotDirectory) {
      await mkdir(screenshotDirectory, { recursive: true });
      await page.screenshot({ path: join(screenshotDirectory, `home-${width}x844.png`), animations: "disabled" });
    }
    console.log(`[home launcher] inspected ${width}x844 with five authorized destinations`);
  }

  await page.getByRole("link", { name: /Open this service plan/ }).click();
  await page.getByTestId("fixture-plans").waitFor();
  assert.equal(await page.getByTestId("opened-service-plan").textContent(), `service-1@${localDate}`, "Home should open the specific upcoming service plan");
  await page.goBack();
  await page.getByRole("heading", { name: "Upcoming service" }).waitFor();

  await page.getByRole("link", { name: "Songs" }).click();
  await page.getByTestId("fixture-songs").waitFor();
  assert.equal(await page.getByRole("link", { name: "Songs" }).getAttribute("aria-current"), "page");
  await page.getByRole("link", { name: "Schedule" }).click();
  await page.getByTestId("fixture-schedule").waitFor();
  assert.equal(await page.getByRole("link", { name: "Schedule" }).getAttribute("aria-current"), "page");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("link", { name: "More" }).click();
  await screenlessWait(page, "More");
  await page.getByRole("heading", { name: "Presentation and live tools" }).waitFor();
  assert.ok(await page.getByRole("link", { name: /Current Service Viewer/ }).count() === 1);
  assert.ok(await page.getByRole("link", { name: /Current Service Workspace/ }).count() === 1);
  for (const label of ["Text Master", "Overlays", "Lobby Screens", "Credits Editor", "Board moderation", "My Teams", "Teams and Services", "Resources", "Church administration", "Support", "Privacy policy", "Terms of service"]) {
    assert.equal(await page.getByRole("link", { name: new RegExp(label, "i") }).count(), 1, `More should expose ${label} for the admin fixture`);
  }
  assert.equal(await page.getByRole("link", { name: "More" }).getAttribute("aria-current"), "page");
  if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, "more-390x844.png"), animations: "disabled" });
  await page.getByRole("heading", { name: "Display outputs" }).scrollIntoViewIfNeeded();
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
    await page.getByTestId("home-mobile").waitFor();
    assert.ok(await page.getByTestId("primary-navigation").isVisible(), `bottom navigation should remain visible at ${width}x${height}`);
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= width, `Home should not overflow at ${width}x${height}`);
    if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, name), animations: "disabled" });
  }

  await page.goto(`${baseUrl}?mode=volunteer#/home`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("home-mobile").waitFor();
  const volunteerNavLabels = await page.getByTestId("primary-navigation").locator("a").allTextContents();
  assert.deepEqual(volunteerNavLabels.map((label) => label.trim()), ["Home", "Schedule", "More"], "restricted volunteers should see only permitted primary destinations");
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
  await page.getByTestId("home-mobile").waitFor();
  assert.deepEqual((await page.getByTestId("primary-navigation").locator("a").allTextContents()).map((label) => label.trim()), ["Home", "Songs", "More"]);
  if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, "home-guest-390x844.png"), animations: "disabled" });

  await page.goto(`${baseUrl}#/home`);
  for (const width of [1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.getByTestId("home-content").waitFor();
    assert.ok(await page.getByRole("heading", { name: "Management" }).isVisible());
    assert.equal(await page.getByTestId("home-mobile").count(), 0, "desktop Home should mount only the directory layout");
    assert.equal(await page.getByTestId("primary-navigation").isVisible(), false, "desktop navigation should remain unchanged");
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= width, `desktop Home should not overflow at ${width}px`);
    if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, `home-${width}x900.png`), animations: "disabled" });
  }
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
