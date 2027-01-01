import { build, createServer, preview, transformWithEsbuild } from "vite";
import react from "@vitejs/plugin-react";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";

// Run from client/. This mounts the production Teams shell and real ScheduleTab
// in Chromium with deterministic local fixtures and no application API access.
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "@playwright/test");
const root = process.cwd();

const fixture = [
  'import React, { Profiler } from "react";',
  'import { createRoot } from "react-dom/client";',
  'import { Provider } from "react-redux";',
  'import { configureStore } from "@reduxjs/toolkit";',
  'import { HashRouter, Route, Routes } from "react-router-dom";',
  'import TeamsAndServices from "/src/pages/Teams/TeamsAndServices";',
  'import { GlobalInfoContext } from "/src/context/globalInfo";',
  'import { ToastProvider } from "/src/context/toastContext";',
  'import "/src/index.css";',
  'window.__schedulesProfile = { longTasks: [], commits: [], memberDetailsMs: 0, memberDetailsCount: 0 };',
  'const fixtureStore = configureStore({ reducer: (state = { undoable: { present: { preferences: { scrollbarWidth: "0px" } } }, controllerProfiles: { list: [], isLoaded: true, syncedChurchId: "fixture-church", remoteRevision: 0 } }) => state });',
  'try { new PerformanceObserver((list) => list.getEntries().forEach((entry) => window.__schedulesProfile.longTasks.push({ startTime: entry.startTime, duration: entry.duration }))).observe({ entryTypes: ["longtask"] }); } catch {}',
  'const onRender = (id, phase, actualDuration, baseDuration, startTime, commitTime) => window.__schedulesProfile.commits.push({ id, phase, actualDuration, startTime, commitTime });',
  'createRoot(document.getElementById("root")).render(',
  '  <Provider store={fixtureStore}><GlobalInfoContext.Provider value={{ loginState: "loggedIn", churchId: "fixture-church", churchName: "Fixture Church", role: "admin" }}>',
  '    <ToastProvider><Profiler id="teams-shell" onRender={onRender}><HashRouter><Routes>',
  '      <Route path="/teams-and-services/*" element={<TeamsAndServices />} />',
  '      <Route path="/home" element={<div>Home</div>} />',
  '    </Routes></HashRouter></Profiler></ToastProvider>',
  '  </GlobalInfoContext.Provider></Provider>',
  ');',
].join("\n");

const schedulesPage = [
  'import React, { Profiler } from "react";',
  'import ScheduleTab from "/src/pages/Teams/schedule/ScheduleTab";',
  'import { useTeamsPage } from "/src/pages/Teams/TeamsPageContext";',
  'window.__schedulesPageModuleLoaded = true; window.__schedulesModuleReadyAt = performance.now();',
  'const onScheduleRender = (id, phase, actualDuration, baseDuration, startTime, commitTime) => window.__schedulesProfile.commits.push({ id, phase, actualDuration, startTime, commitTime });',
  'const noop = () => {};',
  'export default React.memo(function TeamsSchedulesPage() {',
  '  const state = useTeamsPage();',
  '  return <Profiler id="ScheduleTab" onRender={onScheduleRender}><ScheduleTab data={state.pageData} serviceTimeZone={state.serviceTimeZone} canEdit={true} editableTeamIds={state.editableTeamIds} canEditMember={() => true} selectedScheduleId="" setSelectedScheduleId={noop} scheduleDrafts={{}} onScheduleSaved={noop} onScheduleRemoved={noop} onMemberSaved={noop} onTeamSaved={noop} onScheduleDraftChanged={noop} onScheduleDraftFlush={noop} onScheduleDraftClear={noop} trackTeamsSave={(run) => run} onImported={noop} /></Profiler>;',
  '});',
].join("\n");

const genericPage = [
  'import React from "react";',
  'import { useLocation } from "react-router-dom";',
  'export default function FixturePage() { const { pathname } = useLocation(); return <main><h1>Fixture section</h1><p>{pathname}</p></main>; }',
].join("\n");

const schedulesPerformancePlugin = {
    name: "schedules-performance-fixture",
    enforce: "pre",
    resolveId(id) {
      if (id === "/schedules-performance-fixture.tsx") return "\0schedules-performance-fixture.tsx";
    },
    async load(id) {
      if (id === "\0schedules-performance-fixture.tsx") {
        return (await transformWithEsbuild(fixture, "schedules-performance-fixture.tsx", { loader: "tsx", jsx: "automatic" })).code;
      }
      const path = id.replaceAll("\\", "/");
      if (path.endsWith("/Teams/TeamsPageContext.tsx")) {
        return [
          'import { getAvailableTeamsNavSections } from "/src/pages/Teams/teamsNavSections";',
          'const members = Array.from({ length: 20 }, (_, index) => ({ memberId: "member-" + index, churchId: "fixture-church", firstName: "Member", lastName: String(index), positionIds: ["camera"], blockoutDates: [] }));',
          'const team = { teamId: "media", churchId: "fixture-church", name: "Media", memberIds: members.map((member) => member.memberId) };',
          'const position = { positionId: "camera", churchId: "fixture-church", teamId: "media", name: "Camera" };',
          'const service = { id: "weekly-service", serviceId: "weekly-service", churchId: "fixture-church", name: "Weekly service", timerType: "countdown", reccurence: "weekly", dayOfWeek: 0, time: "10:00", startDateISO: "2025-01-01", positionRequirements: [{ positionId: "camera", count: 1 }] };',
          'const services = [service];',
          'const schedules = Array.from({ length: 5 }, (_, scheduleIndex) => {',
          '  const year = 2021 + scheduleIndex;',
          '  const occurrences = [];',
          '  for (let date = new Date(Date.UTC(year, 0, 1)); date.getUTCFullYear() === year; date.setUTCDate(date.getUTCDate() + 1)) {',
          '    if (date.getUTCDay() !== 0) continue;',
          '    const plainDate = date.toISOString().slice(0, 10);',
          '    const startsAt = plainDate + "T10:00:00.000Z";',
          '    occurrences.push({ occurrenceId: "weekly-service@" + plainDate, logicalOccurrenceId: "weekly-service@" + plainDate, serviceId: "weekly-service", name: "Weekly service", startsAt, serviceDate: plainDate, positionRequirements: [{ positionId: "camera", count: 1 }] });',
          '    if (occurrences.length === 52) break;',
          '  }',
          '  const assignments = Object.fromEntries(occurrences.map((occurrence, index) => [occurrence.occurrenceId, { "camera::0": { primaryMemberId: "member-" + (index % members.length) } }]));',
          '  return { scheduleId: "history-" + year, churchId: "fixture-church", name: "History " + year, teamId: "media", startDate: year + "-01-01", endDate: year + "-12-31", serviceIds: ["weekly-service"], occurrences, assignments };',
          '});',
          'const pageData = { members, positions: [position], teams: [team], teamRoles: [], qualificationAreas: [], qualificationLevels: [], services, schedules, intakeForms: [], intakeSubmissions: [], intakeRecipients: [] };',
          'const availableNavSections = getAvailableTeamsNavSections({ hasTeamsWorkspaceAccess: true, hasBroadTeamsReadAccess: true, canViewServices: true });',
          'const state = { loading: false, accessDenied: false, canViewServices: true, pageData, churchId: "fixture-church", churchName: "Fixture Church", toolbarLogos: [], serviceTimeZone: "UTC", serviceTimeZoneStatus: "ready", availableNavSections, editableTeamIds: new Set(["media"]), canEditTeams: true, canEditAnyTeam: true, canEditTeam: () => true, editableMemberIds: new Set(members.map((member) => member.memberId)), selectedScheduleId: "", scheduleDrafts: {}, upsertData: () => {}, removeData: () => {}, trackTeamsSave: (run) => run, updateSelectedScheduleId: () => {}, updateScheduleDraft: () => {}, flushScheduleDraft: () => {}, clearScheduleDraft: () => {}, refresh: async () => {} };',
          'export const TeamsPageProvider = ({ children }) => children;',
          'export const useTeamsPage = () => state;',
        ].join("\n");
      }
      if (path.endsWith("/Teams/pages/TeamsSchedulesPage.tsx")) return schedulesPage;
      if (/\/Teams\/pages\/Teams\w+Page\.tsx$/.test(path)) return genericPage;
      if (path.endsWith("/context/controllerInfo.tsx")) return 'import { createContext } from "react"; export const ControllerInfoContext = createContext({});';
      if (path.endsWith("/context/globalInfo.tsx")) return 'import { createContext } from "react"; export const GlobalInfoContext = createContext({});';
      if (path.endsWith("/context/churchServiceTimeZone.tsx")) return 'export const useChurchServiceTimeZone = () => ({ timeZone: "UTC", isConfigured: true, status: "ready" });';
      if (path.endsWith("/ToolbarElements/UserSection.tsx")) return 'export default function UserSection() { return null; }';
      if (path.endsWith("/hooks/useAboutChangelogMenu.tsx")) return 'export const useAboutChangelogMenu = () => ({ aboutChangelogMenuItems: [], aboutChangelogModals: null, updateReadyVersion: "" });';
    },
    transform(code, id) {
      if (!id.replaceAll("\\", "/").endsWith("/ScheduleMembersPanel.tsx")) return;
      const measure = (expression) => `renderDetails={() => { const startedAt = performance.now(); const details = ${expression}; window.__schedulesProfile.memberDetailsMs += performance.now() - startedAt; window.__schedulesProfile.memberDetailsCount += 1; return details; }}`;
      return code
        .replaceAll("renderDetails={() => renderMemberDetails(member)}", measure("renderMemberDetails(member)"))
        .replaceAll("renderDetails={() => renderMemberDetails(row.member)}", measure("renderMemberDetails(row.member)"));
    },
    configureServer(viteServer) {
      viteServer.middlewares.use(async (req, res, next) => {
        if (req.url?.split("?")[0] !== "/navigation-performance") return next();
        res.setHeader("Content-Type", "text/html");
        res.end(await viteServer.transformIndexHtml(req.url, '<html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/schedules-performance-fixture.tsx"></script></body></html>'));
      });
    },
  };
const baselineMode = process.argv.includes("--baseline");
const baselineSource = (file) => execFileSync("git", ["show", `HEAD:${file}`], {
  cwd: resolve(root, ".."),
  encoding: "utf8",
});
const baselineFiles = baselineMode ? {
  scheduleTab: baselineSource("client/src/pages/Teams/schedule/ScheduleTab.tsx"),
  scheduleToolbar: baselineSource("client/src/pages/Teams/schedule/ScheduleToolbar.tsx"),
  scheduleToolbarCss: baselineSource("client/src/pages/Teams/schedule/scheduleToolbar.css"),
  staffingSummary: baselineSource("client/src/pages/Teams/schedule/ScheduleStaffingSummary.tsx"),
  rangeSelector: baselineSource("client/src/pages/Teams/components/RangeSelector.tsx"),
} : null;
const baselineSourcePlugin = baselineMode ? {
  name: "schedule-toolbar-before-source",
  enforce: "pre",
  resolveId(source, importer) {
    if (source === "./ScheduleToolbar" && importer?.replaceAll("\\", "/").endsWith("/schedule/ScheduleTab.tsx")) {
      return resolve(root, "src/pages/Teams/schedule/ScheduleToolbar.tsx");
    }
  },
  load(id) {
    const normalized = id.replaceAll("\\", "/");
    if (normalized.endsWith("/schedule/ScheduleTab.tsx")) return baselineFiles.scheduleTab;
    if (normalized.endsWith("/schedule/ScheduleToolbar.tsx")) return baselineFiles.scheduleToolbar;
    if (normalized.endsWith("/schedule/scheduleToolbar.css")) return baselineFiles.scheduleToolbarCss;
    if (normalized.endsWith("/schedule/ScheduleStaffingSummary.tsx")) return baselineFiles.staffingSummary;
    if (normalized.endsWith("/Teams/components/RangeSelector.tsx")) return baselineFiles.rangeSelector;
  },
} : null;
const fixturePlugins = () => [
  ...(baselineSourcePlugin ? [baselineSourcePlugin] : []),
  schedulesPerformancePlugin,
  react(),
];
const responsiveOnly = process.argv.includes("--responsive-only");
const responsiveOutDir = resolve(root, "node_modules/.cache/schedule-toolbar-responsive-" + process.pid);
let server;
let previewServer;
let localOrigin;
if (responsiveOnly) {
  await build({
    configFile: false,
    root,
    plugins: fixturePlugins(),
    resolve: { alias: { "@": resolve(root, "src") } },
    build: {
      outDir: responsiveOutDir,
      emptyOutDir: true,
      rollupOptions: { input: resolve(root, "e2e/schedules-performance.html") },
    },
  });
  previewServer = await preview({
    configFile: false,
    root,
    build: { outDir: responsiveOutDir },
    preview: { host: "127.0.0.1", port: 3113, strictPort: true },
  });
  localOrigin = "http://127.0.0.1:3113";
} else {
  server = await createServer({
    configFile: false,
    root,
    plugins: fixturePlugins(),
    optimizeDeps: { entries: ["src/pages/Teams/TeamsAndServices.tsx"] },
    resolve: { alias: { "@": resolve(root, "src") } },
    server: { host: "127.0.0.1", port: 3113, strictPort: true },
  });
  await server.listen();
  localOrigin = "http://127.0.0.1:3113";
}
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.route("**/*", (route) => new URL(route.request().url()).origin === localOrigin
    ? route.continue()
    : route.abort("blockedbyclient"));
  await page.goto(localOrigin + (responsiveOnly ? "/e2e/schedules-performance.html" : "/navigation-performance") + "#/teams-and-services/members");
  await page.waitForTimeout(1000);
  if (await page.getByRole("heading", { name: "Fixture section" }).count() === 0) {
    console.error("Browser fixture did not reach Members:", await page.locator("body").innerText(), errors);
  }
  await page.getByRole("heading", { name: "Fixture section" }).waitFor();

  const nav = page.getByRole("navigation", { name: "Teams and Services sections" });
  const schedulesLink = nav.getByRole("link", { name: "Schedules", exact: true });
  const membersLink = nav.getByRole("link", { name: "Members", exact: true });
  const scheduleReady = page.locator('[aria-label="Team schedule toolbar"]');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 100 });
  await cdp.send("Performance.enable");
  const browserMetrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]));
  const beforeFirstVisitMetrics = await browserMetrics();
  await cdp.send("Profiler.start");
  await page.evaluate(() => { window.__profileVisitStart = performance.now(); });
  await schedulesLink.click();
  const loading = page.getByRole("status", { name: "Loading schedules" });
  const skeletonSeen = await loading.isVisible().catch(() => false);
  try {
    await scheduleReady.waitFor({ timeout: 60000 });
  } catch (error) {
    console.error("Schedules did not reach ready:", await page.locator("body").innerText(), errors, await page.url());
    throw error;
  }
  const firstVisitProfile = await cdp.send("Profiler.stop");
  const afterFirstVisitMetrics = await browserMetrics();
  const firstVisit = await page.evaluate(() => ({
    startedAtMs: window.__profileVisitStart,
    durationMs: performance.now() - window.__profileVisitStart,
    moduleReadyOffsetMs: window.__schedulesModuleReadyAt - window.__profileVisitStart,
    profile: window.__schedulesProfile,
    memberDetailsRenderMs: window.__schedulesProfile.memberDetailsMs,
    memberDetailsRenderCount: window.__schedulesProfile.memberDetailsCount,
    url: window.location.hash,
    scheduleModuleLoaded: Boolean(window.__schedulesPageModuleLoaded),
    moduleResources: performance.getEntriesByType("resource")
      .filter(({ name }) => /TeamsSchedulesPage|ScheduleTab|teamSchedulePeriod/.test(name))
      .map(({ name, duration, transferSize }) => ({ name, duration, transferSize })),
  }));
  if (!responsiveOnly) assert(skeletonSeen, "Schedules skeleton should display while its lazy module is pending");
  assert.equal(firstVisit.memberDetailsRenderCount, 0, "collapsed member details should not be built on the initial visit");
  assert(firstVisit.url.endsWith("/teams-and-services/schedules"));
  assert.equal(await schedulesLink.getAttribute("aria-current"), "page");

  if (baselineMode) {
    await mkdir(resolve(root, "../test-results"), { recursive: true });
    for (const viewport of [
      { width: 390, height: 844, name: "mobile" },
      { width: 768, height: 1024, name: "tablet" },
      { width: 1038, height: 900, name: "narrow-desktop" },
      { width: 1440, height: 900, name: "desktop" },
    ]) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.screenshot({
        path: resolve(root, `../test-results/schedule-toolbar-before-${viewport.name}.png`),
        fullPage: true,
      });
      const beforeMeasurements = await page.evaluate(() => {
        const toolbar = document.querySelector('[aria-label="Team schedule toolbar"]');
        const bounds = toolbar?.getBoundingClientRect();
        return {
          toolbarHeight: bounds?.height ?? null,
          buttons: Array.from(toolbar?.querySelectorAll("button[aria-label]") || []).map((button) => {
            const rect = button.getBoundingClientRect();
            return { label: button.getAttribute("aria-label"), width: rect.width, height: rect.height };
          }),
        };
      });
      console.log(`BEFORE ${viewport.name} ${JSON.stringify(beforeMeasurements)}`);
    }
    console.log("PASS captured the existing schedule layout at four responsive widths");
    await browser.close();
    await previewServer?.close();
    process.exit(0);
  }

  const staffingSummary = page.getByRole("status", { name: "Schedule staffing summary" });
  await staffingSummary.waitFor({ state: "visible" });
  const lifecycleBanner = page.getByRole("group", { name: "Schedule status banner" });
  await lifecycleBanner.waitFor({ state: "visible" });
  const scheduleToolbar = page.getByRole("toolbar", { name: "Team schedule toolbar" });
  await scheduleToolbar.waitFor({ state: "visible" });
  for (const viewport of [
    { width: 320, height: 720 },
    { width: 375, height: 812 },
    { width: 390, height: 844 },
    { width: 430, height: 932 },
    { width: 768, height: 1024 },
    { width: 1024, height: 900 },
    { width: 1038, height: 900 },
    { width: 1100, height: 900 },
    { width: 1280, height: 900 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    const layout = await page.evaluate(() => {
      const banner = document.querySelector('[aria-label="Schedule status banner"]');
      const summary = document.querySelector('[aria-label="Schedule staffing summary"]');
      const toolbar = document.querySelector('[aria-label="Team schedule toolbar"]');
      const controls = toolbar?.querySelector('[aria-label="Schedule actions"]');
      const selection = document.querySelector('[aria-label="Schedule selection"]');
      const rangeControls = document.querySelector('[data-testid="range-selector-controls"]');
      const presetButtons = document.querySelector('[data-testid="range-preset-buttons"]');
      const presetDropdown = rangeControls?.querySelector(':scope > div:nth-child(2)');
      const title = document.querySelector('[aria-label="Team schedule identity"]');
      const header = toolbar?.parentElement;
      const workspace = document.querySelector('[aria-busy]');
      const moreButton = toolbar?.querySelector('[aria-label="More schedule actions"]');
      if (!banner || !summary || !toolbar || !controls || !selection || !rangeControls || !presetButtons || !presetDropdown || !title || !moreButton) return null;
      const bannerBounds = banner.getBoundingClientRect();
      const summaryBounds = summary.getBoundingClientRect();
      const toolbarBounds = toolbar.getBoundingClientRect();
      const controlBounds = controls.getBoundingClientRect();
      const moreBounds = moreButton.getBoundingClientRect();
      const actionButtons = Array.from(toolbar.querySelectorAll('button[aria-label]')).map((button) => {
        const bounds = button.getBoundingClientRect();
        return { label: button.getAttribute("aria-label"), top: bounds.top, width: bounds.width, height: bounds.height };
      });
      const selectionBounds = selection.getBoundingClientRect();
      const rangeBounds = rangeControls.getBoundingClientRect();
      const titleBounds = title.getBoundingClientRect();
      const headerBounds = header?.getBoundingClientRect();
      const presetButtonsVisible = getComputedStyle(presetButtons.parentElement).display !== "none";
      const presetDropdownVisible = getComputedStyle(presetDropdown).display !== "none";
      const dateSummary = rangeControls.querySelector('[aria-live="polite"]');
      return {
        banner: {
          top: bannerBounds.top,
          bottom: bannerBounds.bottom,
          left: bannerBounds.left,
          right: bannerBounds.right,
          clientWidth: banner.clientWidth,
          scrollWidth: banner.scrollWidth,
        },
        toolbar: {
          top: toolbarBounds.top,
          bottom: toolbarBounds.bottom,
          height: toolbarBounds.height,
          left: toolbarBounds.left,
          right: toolbarBounds.right,
          clientWidth: toolbar.clientWidth,
          scrollWidth: toolbar.scrollWidth,
        },
        selection: { top: selectionBounds.top, bottom: selectionBounds.bottom, left: selectionBounds.left, right: selectionBounds.right, scrollWidth: selection.scrollWidth, clientWidth: selection.clientWidth },
        range: {
          width: rangeBounds.width,
          presetButtonsVisible,
          presetDropdownVisible,
          dateSummary: dateSummary ? {
            top: dateSummary.getBoundingClientRect().top,
            height: dateSummary.getBoundingClientRect().height,
            right: dateSummary.getBoundingClientRect().right,
            whiteSpace: getComputedStyle(dateSummary).whiteSpace,
            nextArrowLeft: rangeControls.querySelector('[aria-label="Next period"]')?.getBoundingClientRect().left,
          } : null,
        },
        title: { top: titleBounds.top, bottom: titleBounds.bottom, left: titleBounds.left, right: titleBounds.right },
        header: headerBounds ? { right: headerBounds.right } : null,
        workspaceTop: workspace?.getBoundingClientRect().top ?? null,
        summary: {
          top: summaryBounds.top,
          left: summaryBounds.left,
          right: summaryBounds.right,
          bottom: summaryBounds.bottom,
          clientWidth: summary.clientWidth,
          scrollWidth: summary.scrollWidth,
          metricTops: Array.from(summary.children).slice(0, 3).map((child) => child.getBoundingClientRect().top),
        },
        controls: {
          left: controlBounds.left,
          right: controlBounds.right,
          top: controlBounds.top,
          clientWidth: controls.clientWidth,
          scrollWidth: controls.scrollWidth,
        },
        moreButton: { left: moreBounds.left, right: moreBounds.right, width: moreBounds.width, height: moreBounds.height, className: moreButton.className, minWidth: getComputedStyle(moreButton).minWidth, minHeight: getComputedStyle(moreButton).minHeight, mediaWidth: document.documentElement.clientWidth },
        actionButtons,
        moreButtonCount: toolbar.querySelectorAll('[aria-label="More schedule actions"]').length,
        documentScrollWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
      };
    });
    assert(layout, `schedule staffing summary, controls, and More menu should render at ${viewport.width}px`);
    assert(layout.banner.left >= 0 && layout.banner.right <= viewport.width,
      `lifecycle banner should fit at ${viewport.width}px: ${JSON.stringify(layout)}`);
    assert(layout.banner.scrollWidth <= layout.banner.clientWidth,
      `lifecycle banner should wrap without horizontal overflow at ${viewport.width}px: ${JSON.stringify(layout.banner)}`);
    assert(layout.selection.bottom <= layout.banner.top && layout.banner.bottom <= layout.summary.top,
      `selection, lifecycle banner, and staffing summary should be separate in order at ${viewport.width}px: ${JSON.stringify(layout)}`);
    assert(layout.summary.left >= 0 && layout.summary.right <= viewport.width,
      `staffing summary should fit the schedule header at ${viewport.width}px: ${JSON.stringify(layout)}`);
    assert(layout.summary.scrollWidth <= layout.summary.clientWidth,
      `staffing summary content should not overflow at ${viewport.width}px: ${JSON.stringify(layout)}`);
    assert(layout.controls.left >= 0 && layout.controls.right <= viewport.width,
      `schedule actions should fit the header at ${viewport.width}px: ${JSON.stringify(layout)}`);
    assert(layout.controls.scrollWidth <= layout.controls.clientWidth,
      `schedule controls should wrap without horizontal overflow at ${viewport.width}px: ${JSON.stringify(layout)}`);
    assert(layout.toolbar.scrollWidth <= layout.toolbar.clientWidth,
      `schedule toolbar should wrap without horizontal overflow at ${viewport.width}px: ${JSON.stringify(layout.toolbar)}`);
    if (viewport.width >= 1280) {
      assert(Math.abs(layout.title.top - layout.toolbar.top) <= 4 && layout.title.right <= layout.toolbar.left,
        `page title and actions should share a row at ${viewport.width}px: ${JSON.stringify({ title: layout.title, toolbar: layout.toolbar })}`);
      assert(layout.toolbar.right >= layout.header.right - 4,
        `action toolbar should align with the header's right edge at ${viewport.width}px: ${JSON.stringify({ toolbar: layout.toolbar, header: layout.header })}`);
    }
    assert(layout.documentScrollWidth <= layout.viewportWidth,
      `schedule should not overflow horizontally at ${viewport.width}px: ${JSON.stringify(layout)}`);
    assert(layout.moreButton.left >= 0 && layout.moreButton.right <= viewport.width,
      `More schedule actions should remain visible at ${viewport.width}px: ${JSON.stringify(layout.moreButton)}`);
    if (viewport.width === 320 || viewport.width === 375 || viewport.width === 390 || viewport.width === 430 || viewport.width === 1440) {
      console.log(`AFTER ${viewport.width}px ${JSON.stringify({ toolbarHeight: layout.toolbar.height, controls: layout.actionButtons })}`);
    }
    const expectedTouchTarget = viewport.width < 768 ? 44 : 32;
    if (viewport.width < 768) {
      assert.equal(layout.toolbar.height, 44, `phone toolbar should measure exactly 44px at ${viewport.width}px: ${JSON.stringify(layout.toolbar)}`);
      assert(layout.actionButtons.every((button) => button.height === 44 && button.width === 44),
        `phone toolbar controls should measure 44x44px at ${viewport.width}px: ${JSON.stringify(layout.actionButtons)}`);
      assert(layout.actionButtons.every((button) => Math.abs(button.top - layout.toolbar.top) <= 1),
        `phone toolbar actions should stay in one row at ${viewport.width}px: ${JSON.stringify(layout.actionButtons)}`);
    }
    assert(layout.moreButton.width >= expectedTouchTarget && layout.moreButton.height >= expectedTouchTarget,
      `More schedule actions should meet the ${expectedTouchTarget}px control target at ${viewport.width}px: ${JSON.stringify(layout.moreButton)}`);
    assert.equal(layout.moreButtonCount, 1, `exactly one schedule-wide overflow trigger is mounted at ${viewport.width}px`);
    assert.equal(layout.range.presetButtonsVisible, layout.range.width >= 576,
      `range presets should follow available control width at ${viewport.width}px: ${JSON.stringify(layout.range)}`);
    assert.equal(layout.range.presetDropdownVisible, layout.range.width < 576,
      `range dropdown should appear before presets become cramped at ${viewport.width}px: ${JSON.stringify(layout.range)}`);
    assert(layout.range.presetButtonsVisible !== layout.range.presetDropdownVisible,
      `exactly one range preset presentation should be visible at ${viewport.width}px`);
    assert(layout.range.dateSummary?.height <= 20 && layout.range.dateSummary?.whiteSpace === "nowrap",
      `displayed date and navigation should stay on one line at ${viewport.width}px: ${JSON.stringify(layout.range)}`);
    assert(layout.range.dateSummary.nextArrowLeft - layout.range.dateSummary.right >= 0 && layout.range.dateSummary.nextArrowLeft - layout.range.dateSummary.right <= 12,
      `next-period arrow should stay beside the date summary at ${viewport.width}px: ${JSON.stringify(layout.range)}`);
    assert(layout.selection.scrollWidth <= layout.selection.clientWidth,
      `selection controls should not overflow at ${viewport.width}px: ${JSON.stringify(layout.selection)}`);
    if (viewport.width >= 1024) {
      assert(Math.max(...layout.summary.metricTops.slice(0, 3)) - Math.min(...layout.summary.metricTops.slice(0, 3)) <= 2,
        `desktop metrics should remain on one row at ${viewport.width}px: ${JSON.stringify(layout.summary.metricTops)}`);
    } else if (viewport.width >= 640) {
      assert(Math.max(...layout.summary.metricTops.slice(0, 3)) - Math.min(...layout.summary.metricTops.slice(0, 3)) <= 2,
        `tablet metrics should remain readable at ${viewport.width}px: ${JSON.stringify(layout.summary.metricTops)}`);
      assert(layout.summary.metricTops[0] === layout.summary.metricTops[1] && layout.summary.metricTops[1] === layout.summary.metricTops[2],
        `tablet summary metrics should use one compact row at ${viewport.width}px: ${JSON.stringify(layout.summary.metricTops)}`);
    } else {
      assert(Math.max(...layout.summary.metricTops) - Math.min(...layout.summary.metricTops) <= 2,
        `mobile metrics should use three compact columns at ${viewport.width}px: ${JSON.stringify(layout.summary.metricTops)}`);
    }
    if ([390, 768, 1038, 1440].includes(viewport.width)) {
      await mkdir(resolve(root, "../test-results"), { recursive: true });
      const label = ({ 390: "mobile", 768: "tablet", 1038: "narrow-desktop", 1440: "desktop" })[viewport.width];
      await page.screenshot({ path: resolve(root, `../test-results/schedule-toolbar-${label}.png`), fullPage: true });
      await page.getByRole("button", { name: "More schedule actions" }).click();
      await page.getByRole("menu").waitFor({ state: "visible" });
      await page.waitForTimeout(450);
      assert.equal(await page.locator('[aria-label="More schedule actions"]').count(), 1, "one schedule-wide overflow trigger remains mounted");
      assert.equal(await page.getByRole("menu").count(), 1, "one schedule-wide overflow menu is open");
      await page.screenshot({ path: resolve(root, `../test-results/schedule-toolbar-overflow-${label}.png`), fullPage: true });
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "hidden" });
      await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    }
  }
  for (const width of [320, 390, 768, 1024, 1038, 1100, 1280, 1440, 1920, 1038, 768, 390, 1440]) {
    await page.setViewportSize({ width, height: width < 400 ? 844 : 900 });
    await page.waitForTimeout(25);
    const resizeCheck = await page.evaluate(() => ({
      width: window.innerWidth,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      dateLines: document.querySelector('[data-testid="range-selector-controls"] [aria-live="polite"]')?.getClientRects().length ?? 0,
      dateHeight: document.querySelector('[data-testid="range-selector-controls"] [aria-live="polite"]')?.getBoundingClientRect().height ?? 0,
    }));
    assert.equal(resizeCheck.overflow, false, `continuous resize should not introduce horizontal overflow at ${width}px`);
    assert(resizeCheck.dateLines <= 1 && resizeCheck.dateHeight <= 20, `date navigation should remain single-line during resize at ${width}px: ${JSON.stringify(resizeCheck)}`);
  }
  for (const width of [390, 768]) {
    await page.setViewportSize({ width, height: width < 500 ? 500 : 600 });
    const stickyLayout = await page.evaluate(async () => {
      const scrollOwner = document.querySelector(".teams-section-scroll");
      const toolbar = document.querySelector('[aria-label="Team schedule toolbar"]');
      const selection = document.querySelector('[aria-label="Schedule selection"]');
      const banner = document.querySelector('[aria-label="Schedule status banner"]');
      const summary = document.querySelector('[aria-label="Schedule staffing summary"]');
      if (!scrollOwner || !toolbar || !selection || !banner || !summary) return null;
      scrollOwner.scrollTop = scrollOwner.scrollHeight;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const rect = (element) => {
        const bounds = element.getBoundingClientRect();
        return { top: bounds.top, bottom: bounds.bottom };
      };
      return { scrollTop: scrollOwner.scrollTop, maxScroll: scrollOwner.scrollHeight - scrollOwner.clientHeight, scrollOwner: { ...rect(scrollOwner), paddingTop: getComputedStyle(scrollOwner).paddingTop }, toolbar: rect(toolbar), selection: rect(selection), banner: rect(banner), summary: rect(summary) };
    });
    assert(stickyLayout && stickyLayout.maxScroll > 100, `schedule should expose a real deep scroll at ${width}px: ${JSON.stringify(stickyLayout)}`);
    assert(stickyLayout.toolbar.top >= stickyLayout.scrollOwner.top && stickyLayout.toolbar.top - stickyLayout.scrollOwner.top <= Number.parseFloat(stickyLayout.scrollOwner.paddingTop) + 2,
      `toolbar should remain at the schedule scrollport top at ${width}px: ${JSON.stringify(stickyLayout)}`);
    assert(stickyLayout.selection.bottom <= stickyLayout.toolbar.bottom && stickyLayout.banner.bottom <= stickyLayout.toolbar.bottom && stickyLayout.summary.bottom <= stickyLayout.toolbar.bottom,
      `selectors, lifecycle banner, and staffing summary should scroll away at ${width}px: ${JSON.stringify(stickyLayout)}`);
    await page.locator('[aria-label="More schedule actions"]').click();
    await page.getByRole("menu").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await page.getByRole("menu").waitFor({ state: "hidden" });
    assert.equal(await page.locator('[aria-label="More schedule actions"]').evaluate((element) => element === document.activeElement), true,
      `sticky overflow action should open and restore focus at ${width}px`);
    if (width === 390) {
      await mkdir(resolve(root, "../test-results"), { recursive: true });
      await page.screenshot({ path: resolve(root, "../test-results/schedule-toolbar-mobile-sticky.png"), fullPage: true });
    }
    await page.evaluate(() => { const scrollOwner = document.querySelector(".teams-section-scroll"); if (scrollOwner) scrollOwner.scrollTop = 0; });
  }
  await page.keyboard.press("Escape");
  await page.locator('[role="menu"]').waitFor({ state: "hidden" }).catch(() => {});
  await page.setViewportSize({ width: 390, height: 844 });
  const membersToggle = page.locator('[aria-controls="schedule-members-panel"]').first();
  await membersToggle.waitFor({ state: "visible" });
  const membersInitiallyExpanded = await membersToggle.getAttribute("aria-expanded");
  await membersToggle.click();
  assert.notEqual(await membersToggle.getAttribute("aria-expanded"), membersInitiallyExpanded, "Members panel should toggle at mobile widths");
  await page.getByRole("button", { name: "Close drawer" }).click();
  assert.equal(await membersToggle.getAttribute("aria-expanded"), membersInitiallyExpanded, "Members panel should restore its initial state");
  assert.equal(await membersToggle.evaluate((element) => element === document.activeElement), true, "closing Members should restore focus to its header toggle");
  await page.setViewportSize({ width: 1440, height: 900 });
  const collapseSections = page.getByRole("button", { name: "Collapse sections" });
  await collapseSections.click();
  assert.equal(await page.getByRole("button", { name: "Expand sections" }).count(), 1, "Teams sidebar should collapse without losing schedule controls");
  assert.equal(await page.locator('[aria-label="More schedule actions"]').count(), 1, "schedule actions remain available when the sidebar is collapsed");
  await page.getByRole("button", { name: "Expand sections" }).click();
  console.log("PASS schedule layout and range controls at eleven widths plus continuous resize transitions");
  const openLayoutSubmenu = async () => {
    await page.getByRole("button", { name: "More schedule actions" }).click();
    await page.getByRole("menuitem", { name: "Layout" }).hover();
  };
  assert.equal(
    await page.evaluate(() => localStorage.getItem("worshipsyncTeamScheduleAdminLayout")),
    null,
    "the fixture should begin without a stored layout choice",
  );
  await openLayoutSubmenu();
  const selectedCardsOption = page.getByRole("menuitem", { name: /Cards/ });
  assert((await selectedCardsOption.innerText()).includes("\u2713"), "the default Cards layout should be selected");
  assert.equal(
    await page.evaluate(() => localStorage.getItem("worshipsyncTeamScheduleAdminLayout")),
    null,
    "opening the layout submenu should not write a preference",
  );
  await page.getByRole("menuitem", { name: "Grid", exact: true }).click();
  assert.equal(
    await page.evaluate(() => localStorage.getItem("worshipsyncTeamScheduleAdminLayout")),
    "grid",
    "an explicit layout selection should be saved",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await openLayoutSubmenu();
  const selectedGridAfterResize = page.getByRole("menuitem", { name: /Grid/ });
  assert((await selectedGridAfterResize.innerText()).includes("\u2713"), "the selected layout should survive resizing");
  assert.equal(
    await page.evaluate(() => localStorage.getItem("worshipsyncTeamScheduleAdminLayout")),
    "grid",
  );
  console.log("PASS opening does not persist; explicit Grid choice survives resize");
  if (responsiveOnly) {
    await browser.close();
    await previewServer?.close();
    process.exit(0);
  }

  await membersLink.click();
  await page.getByRole("heading", { name: "Fixture section" }).waitFor();
  await page.evaluate(() => { window.__profileVisitStart = performance.now(); });
  await schedulesLink.click();
  await scheduleReady.waitFor({ timeout: 60000 });
  const subsequentVisit = await page.evaluate(() => performance.now() - window.__profileVisitStart);

  const rapidPage = await browser.newPage();
  const rapidErrors = [];
  rapidPage.on("pageerror", (error) => rapidErrors.push(error.message));
  await rapidPage.route("**/src/pages/Teams/pages/TeamsSchedulesPage.tsx*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 500));
    await route.continue();
  });
  await rapidPage.goto(localOrigin + "/navigation-performance#/teams-and-services/members");
  await rapidPage.getByRole("heading", { name: "Fixture section" }).waitFor();
  const rapidNav = rapidPage.getByRole("navigation", { name: "Teams and Services sections" });
  const rapidSchedulesLink = rapidNav.getByRole("link", { name: "Schedules", exact: true });
  const rapidMembersLink = rapidNav.getByRole("link", { name: "Members", exact: true });
  await rapidSchedulesLink.click();
  const rapidLoading = rapidPage.getByRole("status", { name: "Loading schedules" });
  await rapidLoading.waitFor();
  assert.equal(await rapidSchedulesLink.getAttribute("aria-current"), "page");
  assert.equal(await rapidSchedulesLink.getAttribute("aria-busy"), "true");
  assert(new URL(rapidPage.url()).hash.endsWith("/teams-and-services/schedules"));
  const switchStartedAt = await rapidPage.evaluate(() => performance.now());
  await rapidMembersLink.click();
  const delayedSwitchInputMs = await rapidPage.evaluate((startedAt) => performance.now() - startedAt, switchStartedAt);
  await rapidPage.getByRole("heading", { name: "Fixture section" }).waitFor();
  await rapidPage.waitForFunction(() => Boolean(window.__schedulesPageModuleLoaded), { timeout: 60000 });
  const rapidSwitch = {
    url: new URL(rapidPage.url()).hash,
    delayMs: delayedSwitchInputMs,
    active: await rapidMembersLink.getAttribute("aria-current"),
    skeletonVisible: await rapidLoading.isVisible().catch(() => false),
    errors: rapidErrors,
  };
  assert(rapidSwitch.url.endsWith("/teams-and-services/members"), rapidSwitch.url);
  assert.equal(rapidSwitch.active, "page");
  assert.equal(rapidSwitch.skeletonVisible, false);
  assert.equal(rapidErrors.length, 0, rapidErrors.join("\n"));
  assert.equal(errors.length, 0, errors.join("\n"));

  const longTasks = firstVisit.profile.longTasks.filter((entry) =>
    entry.startTime >= firstVisit.startedAtMs &&
    entry.startTime <= firstVisit.startedAtMs + firstVisit.durationMs,
  );
  const scheduleCommits = firstVisit.profile.commits.filter((commit) => commit.id === "ScheduleTab");
  const sampleWeightsByNode = new Map();
  const sampleWeightsByScript = new Map();
  (firstVisitProfile.profile.samples || []).forEach((nodeId, index) => {
    const node = firstVisitProfile.profile.nodes.find(({ id }) => id === nodeId);
    if (!node) return;
    const callFrame = node.callFrame;
    const label = `${callFrame.functionName || "(anonymous)"} @ ${callFrame.url || "(runtime)"}`;
    const sampleWeight = firstVisitProfile.profile.timeDeltas?.[index] || 0;
    sampleWeightsByNode.set(label, (sampleWeightsByNode.get(label) || 0) + sampleWeight);
    if (!label.startsWith("(idle)")) {
      const script = callFrame.url || "(runtime)";
      sampleWeightsByScript.set(script, (sampleWeightsByScript.get(script) || 0) + sampleWeight);
    }
  });
  const topCpuSamples = [...sampleWeightsByNode.entries()]
    .filter(([label]) => !label.startsWith("(idle)"))
    .sort((left, right) => right[1] - left[1])
    .slice(0, 20)
    .map(([label, micros]) => ({ label, sampledMs: Math.round(micros / 1000 * 100) / 100 }));
  const topCpuModules = [...sampleWeightsByScript.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 20)
    .map(([url, micros]) => ({ url, sampledMs: Math.round(micros / 1000 * 100) / 100 }));
  const metricDeltas = Object.fromEntries(["ScriptDuration", "TaskDuration", "LayoutDuration", "RecalcStyleDuration"].map((name) => [name, Math.round(((afterFirstVisitMetrics[name] || 0) - (beforeFirstVisitMetrics[name] || 0)) * 1000) / 1000]));
  console.log(JSON.stringify({
    fixture: { generatedOccurrences: 52, savedOccurrences: 260, savedAssignments: 260, members: 20, timezone: "UTC" },
    firstVisitMs: Math.round(firstVisit.durationMs * 100) / 100,
    memberDetailsRenderMs: Math.round(firstVisit.memberDetailsRenderMs * 100) / 100,
    memberDetailsRenderCount: firstVisit.memberDetailsRenderCount,
    scheduleModuleReadyAfterClickMs: Math.round(firstVisit.moduleReadyOffsetMs * 100) / 100,
    scheduleModuleResources: firstVisit.moduleResources,
    subsequentVisitMs: Math.round(subsequentVisit * 100) / 100,
    delayedSwitchInputMs: Math.round(rapidSwitch.delayMs * 100) / 100,
    matchingLoadingSkeletonObserved: skeletonSeen,
    longestLongTaskMs: Math.round(Math.max(0, ...longTasks.map((entry) => entry.duration)) * 100) / 100,
    longTaskCount: longTasks.length,
    longTasks: longTasks.map((entry) => ({
      afterClickMs: Math.round((entry.startTime - firstVisit.startedAtMs) * 100) / 100,
      durationMs: Math.round(entry.duration * 100) / 100,
    })),
    scheduleReactCommitMs: Math.round(Math.max(0, ...scheduleCommits.map((commit) => commit.actualDuration)) * 100) / 100,
    scheduleReactCommits: scheduleCommits.map(({ phase, actualDuration, startTime }) => ({
      phase,
      durationMs: Math.round(actualDuration * 100) / 100,
      afterClickMs: Math.round((startTime - firstVisit.startedAtMs) * 100) / 100,
    })),
    browserMetricDeltasSeconds: metricDeltas,
    topCpuSamples,
    topCpuModules,
    latestDestination: rapidSwitch.url,
  }, null, 2));
  await rapidPage.close();

  const productionOutDir = resolve(root, "node_modules/.cache/schedules-performance-" + process.pid);
  const productionBuild = await build({
    configFile: false,
    root,
    plugins: fixturePlugins(),
    resolve: { alias: { "@": resolve(root, "src") } },
    build: {
      outDir: productionOutDir,
      emptyOutDir: true,
      rollupOptions: { input: resolve(root, "e2e/schedules-performance.html") },
    },
  });
  const productionPreview = await preview({
    configFile: false,
    root,
    build: { outDir: productionOutDir },
    preview: { host: "127.0.0.1", port: 3114, strictPort: true },
  });
  try {
    const productionPage = await browser.newPage();
    const productionErrors = [];
    productionPage.on("pageerror", (error) => productionErrors.push(error.message));
    await productionPage.route("**/*", (route) => new URL(route.request().url()).origin === "http://127.0.0.1:3114"
      ? route.continue()
      : route.abort("blockedbyclient"));
    await productionPage.goto("http://127.0.0.1:3114/e2e/schedules-performance.html#/teams-and-services/members");
    await productionPage.getByRole("heading", { name: "Fixture section" }).waitFor();
    const productionNav = productionPage.getByRole("navigation", { name: "Teams and Services sections" });
    const productionSchedulesLink = productionNav.getByRole("link", { name: "Schedules", exact: true });
    const productionLoading = productionPage.getByRole("status", { name: "Loading schedules" });
    const productionReady = productionPage.locator('[aria-label="Team schedule identity"]');
    const productionCdp = await productionPage.context().newCDPSession(productionPage);
    await productionCdp.send("Performance.enable");
    await productionCdp.send("Profiler.enable");
    await productionCdp.send("Profiler.setSamplingInterval", { interval: 100 });
    const productionMetricsBefore = Object.fromEntries((await productionCdp.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]));
    await productionCdp.send("Profiler.start");
    await productionPage.evaluate(() => { window.__profileVisitStart = performance.now(); });
    await productionSchedulesLink.click();
    const productionSkeletonSeen = await productionLoading.isVisible().catch(() => false);
    await productionReady.waitFor({ timeout: 60000 });
    const productionProfile = await productionCdp.send("Profiler.stop");
    const productionMetricsAfter = Object.fromEntries((await productionCdp.send("Performance.getMetrics")).metrics.map(({ name, value }) => [name, value]));
    const productionVisit = await productionPage.evaluate(() => ({
      startedAtMs: window.__profileVisitStart,
      durationMs: performance.now() - window.__profileVisitStart,
      url: window.location.hash,
      profile: window.__schedulesProfile,
      memberDetailsRenderMs: window.__schedulesProfile.memberDetailsMs,
      memberDetailsRenderCount: window.__schedulesProfile.memberDetailsCount,
      moduleResources: performance.getEntriesByType("resource")
        .filter(({ name }) => /TeamsSchedulesPage|ScheduleTab|teamSchedulePeriod/.test(name))
        .map(({ name, duration, transferSize }) => ({ name, duration, transferSize })),
    }));
    const productionLongTasks = productionVisit.profile.longTasks.filter((entry) =>
      entry.startTime >= productionVisit.startedAtMs &&
      entry.startTime <= productionVisit.startedAtMs + productionVisit.durationMs,
    );
    const productionScriptSamples = new Map();
    (productionProfile.profile.samples || []).forEach((nodeId, index) => {
      const node = productionProfile.profile.nodes.find(({ id }) => id === nodeId);
      if (!node) return;
      const url = node.callFrame.url || "(runtime)";
      if (url === "(runtime)") return;
      productionScriptSamples.set(url, (productionScriptSamples.get(url) || 0) + (productionProfile.profile.timeDeltas?.[index] || 0));
    });
    const productionMetricDeltas = Object.fromEntries(["ScriptDuration", "TaskDuration", "LayoutDuration", "RecalcStyleDuration"].map((name) => [name, Math.round(((productionMetricsAfter[name] || 0) - (productionMetricsBefore[name] || 0)) * 1000) / 1000]));
    assert(productionSkeletonSeen, "production Schedules skeleton should display while its lazy module is pending");
    assert.equal(productionVisit.memberDetailsRenderCount, 0, "production collapsed member details should not be built on the initial visit");
    assert(productionVisit.url.endsWith("/teams-and-services/schedules"));
    assert.equal(await productionSchedulesLink.getAttribute("aria-current"), "page");
    assert.equal(productionErrors.length, 0, productionErrors.join("\n"));
    console.log(JSON.stringify({
      productionFixture: { generatedOccurrences: 52, savedOccurrences: 260, savedAssignments: 260, members: 20, timezone: "UTC" },
      firstVisitMs: Math.round(productionVisit.durationMs * 100) / 100,
      memberDetailsRenderMs: Math.round(productionVisit.memberDetailsRenderMs * 100) / 100,
      memberDetailsRenderCount: productionVisit.memberDetailsRenderCount,
      matchingLoadingSkeletonObserved: productionSkeletonSeen,
      longestLongTaskMs: Math.round(Math.max(0, ...productionLongTasks.map((entry) => entry.duration)) * 100) / 100,
      longTaskCount: productionLongTasks.length,
      scheduleReactCommitMs: Math.round(Math.max(0, ...(productionVisit.profile.commits || []).filter((commit) => commit.id === "ScheduleTab").map((commit) => commit.actualDuration)) * 100) / 100,
      browserMetricDeltasSeconds: productionMetricDeltas,
      topCpuModules: [...productionScriptSamples.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([url, micros]) => ({ url, sampledMs: Math.round(micros / 1000 * 100) / 100 })),
      scheduleModuleResources: productionVisit.moduleResources,
      buildAssets: Array.isArray(productionBuild)
        ? productionBuild.flatMap((output) => output.output || []).filter((item) => item.type === "chunk" && /TeamsSchedulesPage|ScheduleTab/.test(item.fileName)).map(({ fileName, code }) => ({ fileName, bytes: Buffer.byteLength(code) }))
        : (productionBuild.output || []).filter((item) => item.type === "chunk" && /TeamsSchedulesPage|ScheduleTab/.test(item.fileName)).map(({ fileName, code }) => ({ fileName, bytes: Buffer.byteLength(code) })),
    }, null, 2));
    await productionPage.close();
  } finally {
    await productionPreview.close();
  }
} finally {
  await browser.close();
  await server?.close();
  await previewServer?.close();
}
