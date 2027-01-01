import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { build, preview } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const root = process.cwd();
const outDir = resolve(root, "node_modules/.cache/service-plan-editor-performance-build");
const viteOptions = {
  configFile: false,
  root,
  plugins: [react()],
  resolve: {
    alias: [
      { find: "@", replacement: resolve(root, "src") },
      { find: /^react-dom\/client$/, replacement: "react-dom/profiling" },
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
      input: resolve(root, "e2e/service-plan-editor-performance-fixture.html"),
    },
  },
};

await build(viteOptions);
const server = await preview({
  ...viteOptions,
  preview: { host: "127.0.0.1", port: 3127, strictPort: true },
});
const browser = await chromium.launch({ headless: true });

const percentile = (values, ratio) => {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  return ordered[Math.min(ordered.length - 1, Math.ceil(ratio * ordered.length) - 1)];
};
const summarize = (samples) => {
  const latency = samples.map((sample) => sample.latencyMs);
  const commits = samples.map((sample) => sample.profileActualDurationMs);
  const longTasks = samples.reduce((total, sample) => total + sample.longTaskCount, 0);
  return {
    samples: samples.length,
    latencyMedianMs: Number(percentile(latency, 0.5)?.toFixed(2) ?? 0),
    latencyP95Ms: Number(percentile(latency, 0.95)?.toFixed(2) ?? 0),
    profileActualDurationMedianMs: Number(percentile(commits, 0.5)?.toFixed(2) ?? 0),
    profileActualDurationP95Ms: Number(percentile(commits, 0.95)?.toFixed(2) ?? 0),
    profileCommitsMedian: Number(percentile(samples.map((sample) => sample.commitCount), 0.5)?.toFixed(2) ?? 0),
    longTaskCount: longTasks,
  };
};

try {
  const output = [];
  for (const itemCount of [12, 30, 60, 100]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const saveRequests = [];
    let returnedPlan = null;
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const method = request.method();
      let payload;
      if (path.includes("/service-plans/") && method === "GET") {
        await page.waitForFunction(() => Boolean(window.__servicePlanFixturePlan));
        returnedPlan = await page.evaluate(() => window.__servicePlanFixturePlan);
        payload = { success: true, servicePlan: returnedPlan };
      } else if (path.endsWith("/service-plan-templates")) {
        payload = { success: true, templates: [] };
      } else if (path.endsWith("/service-plan-assignment-history")) {
        payload = { success: true, values: [] };
      } else if (path.endsWith("/service-plan-microphones")) {
        payload = { success: true, microphones: [], audiences: [] };
      } else if (path.endsWith("/service-equipment")) {
        payload = { success: true, equipment: [] };
      } else if (path.includes("/service-plans/") && method === "POST") {
        saveRequests.push(request.postDataJSON());
        payload = {
          success: true,
          servicePlan: {
            ...returnedPlan,
            ...request.postDataJSON(),
            revision: (returnedPlan?.revision || 1) + saveRequests.length,
          },
        };
      } else {
        payload = { success: true };
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(payload),
      });
    });
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.goto("http://127.0.0.1:3127/e2e/service-plan-editor-performance-fixture.html?items=" + itemCount);
    await page.getByRole("button", { name: /^Edit$/i }).waitFor();
    await page.waitForFunction(() => document.querySelectorAll('[data-testid^="service-plan-element-"]').length > 0);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

    const prepareSections = async () => {
      const collapseButtons = page.getByRole("button", { name: "Collapse section" });
      const sectionTotal = await collapseButtons.count();
      for (let index = 0; index < Math.floor(sectionTotal / 2); index += 1) {
        await collapseButtons.first().click();
      }
      const expandNotes = page.getByRole("button", { name: /Expand notes/i });
      const noteCount = Math.min(4, await expandNotes.count());
      for (let index = 0; index < noteCount; index += 1) {
        await expandNotes.first().click();
      }
    };
    await prepareSections();
    const cleanSaveRequestCountAtStart = saveRequests.length;

    const measureTransition = async (expectedMode) => {
      const indexes = await page.evaluate(() => ({
        profileStart: window.__servicePlanProfileEvents.length,
        transitionStart: window.__servicePlanTransitionStarts.length,
        longTaskStart: window.__servicePlanLongTasks.length,
      }));
      const target = expectedMode === "edit" ? "Edit" : "Done";
      await page.getByRole("button", { name: new RegExp("^" + target + "$", "i") }).click();
      const result = await page.evaluate(async ({ mode, profileStart, transitionStart, longTaskStart }) => {
        await new Promise((resolveFrame) => requestAnimationFrame(resolveFrame));
        const transition = window.__servicePlanTransitionStarts[transitionStart];
        const startAt = transition?.at ?? performance.now();
        const endAt = performance.now();
        const profile = window.__servicePlanProfileEvents.slice(profileStart).filter(
          (entry) => entry.commitTime >= startAt && entry.commitTime <= endAt,
        );
        const tasks = (window.__servicePlanLongTasks || []).slice(longTaskStart).filter(
          (entry) => entry.startTime <= endAt && entry.startTime + entry.duration >= startAt,
        );
        return {
          latencyMs: endAt - startAt,
          profileActualDurationMs: profile.reduce((total, entry) => total + entry.actualDuration, 0),
          commitCount: profile.length,
          longTaskCount: tasks.length,
          totalElements: document.querySelectorAll('[data-testid^="service-plan-element-"]').length,
          domNodes: document.querySelectorAll("*").length,
          sectionCount: document.querySelectorAll('[id^="service-plan-section-"]').length,
        };
      }, { mode: expectedMode, ...indexes });
      return result;
    };

    const cleanEdit = [];
    const cleanDone = [];
    for (let sample = 0; sample < 23; sample += 1) {
      const edit = await measureTransition("edit");
      if (sample >= 3) cleanEdit.push(edit);
      const done = await measureTransition("done");
      if (sample >= 3) cleanDone.push(done);
    }
    const cleanSaveRequestCount = saveRequests.length;
    assert.equal(
      cleanSaveRequestCount,
      cleanSaveRequestCountAtStart,
      "clean Edit/Done transitions should not create autosave requests",
    );
    const pendingDone = [];
    const title = page.locator('input[placeholder="Item name"]:visible').first();
    for (let sample = 0; sample < 20; sample += 1) {
      await page.getByRole("button", { name: /^Edit$/i }).click();
      const editedTitle = "Recent fixture edit " + sample;
      await title.fill(editedTitle);
      pendingDone.push(await measureTransition("done"));
      await page.getByText(editedTitle, { exact: true }).waitFor();
    }
    await page.waitForTimeout(1800);
    const lastSavedSections = saveRequests.at(-1)?.sections;
    const lastEditPersisted = JSON.stringify(lastSavedSections || []).includes(
      "Recent fixture edit 19",
    );
    assert.ok(saveRequests.length > cleanSaveRequestCount, "pending edits should autosave");
    assert.ok(lastEditPersisted, "the most recent pre-Done edit should reach autosave");

    const environment = await page.evaluate(() => ({
      userAgent: navigator.userAgent,
      viewport: [window.innerWidth, window.innerHeight],
      hardwareConcurrency: navigator.hardwareConcurrency,
      deviceMemory: navigator.deviceMemory ?? null,
    }));
    const result = {
      itemCount,
      environment,
      dom: pendingDone.at(-1)
        ? {
            mountedElementRows: pendingDone.at(-1).totalElements,
            sectionCount: pendingDone.at(-1).sectionCount,
            domNodes: pendingDone.at(-1).domNodes,
          }
        : null,
      cleanEdit: summarize(cleanEdit),
      cleanDone: summarize(cleanDone),
      pendingEditDone: summarize(pendingDone),
      cleanTransitionSaveRequestCount: cleanSaveRequestCount,
      saveRequestCount: saveRequests.length,
      lastEditPersisted,
      pageErrors,
    };
    assert.deepEqual(pageErrors, [], "production fixture should not report browser errors");
    output.push(result);
    await page.close();
  }
  console.log(JSON.stringify(output, null, 2));
} finally {
  await browser.close();
  await server.close();
}
