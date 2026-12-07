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
  let savedPlan = {
    planId: "responsive-plan-id",
    churchId: "responsive-fixture-church",
    planKey: "responsive-plan",
    serviceId: "responsive-service",
    date: "2026-12-20",
    startsAt: "2026-12-20T10:00:00-05:00",
    name: "Sunday Worship",
    revision: 4,
    sections: [
      { id: "music", name: "Music", phase: "main", elements: [] },
      { id: "reading", name: "Reading", phase: "main", elements: [] },
    ],
  };
  let failNextPlanListRequest = false;
  await page.route("**/api/churches/responsive-fixture-church/service-plans**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const planRoute = url.pathname.endsWith("/responsive-plan");
    if (request.method() === "GET" && !planRoute) {
      if (failNextPlanListRequest) {
        failNextPlanListRequest = false;
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: "Temporary plan-list failure" }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ success: true, servicePlans: [{
          planKey: savedPlan.planKey,
          serviceId: savedPlan.serviceId,
          date: savedPlan.date,
          startsAt: savedPlan.startsAt,
          name: savedPlan.name,
        }] }),
      });
      return;
    }
    if (request.method() === "GET" && planRoute) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, servicePlan: savedPlan }) });
      return;
    }
    if (request.method() === "POST" && planRoute) {
      const payload = request.postDataJSON();
      savedPlan = { ...savedPlan, ...payload, revision: savedPlan.revision + 1 };
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, servicePlan: savedPlan }) });
      return;
    }
    await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "Unknown fixture service plan request" }) });
  });
  await page.route("**/api/lrclib/search**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        { id: 71, trackName: "Test Song", artistName: "Fixture Artist", albumName: "Review before using", duration: 240, plainLyrics: "Verse 1\nFirst result lyrics\n\nChorus\nReview these words before adding them." },
        { id: 72, trackName: "Test Song (Acoustic)", artistName: "Fixture Artist", albumName: "Acoustic version", duration: 245, plainLyrics: "Verse 1\nAlternate lyrics for review." },
      ]),
    });
  });
  await page.goto("http://127.0.0.1:3116/e2e/song-library-responsive-fixture.html");

  const primaryNavigation = page.getByRole("navigation", { name: "Primary navigation" });
  assert.equal(await primaryNavigation.getByRole("link").count(), 5);
  assert.equal(await primaryNavigation.getByRole("link", { name: "Songs", exact: true }).getAttribute("aria-current"), "page");

  const longTitle = "A Long Song Title That Can Wrap Across The Narrow Library Row On A Small Screen";
  const longTitleButton = page.getByRole("button", { name: `View song details for ${longTitle}` });
  await longTitleButton.waitFor();
  assert.equal(await page.getByRole("link", { name: "Create song" }).count(), 1);
  assert.equal(await page.getByRole("button", { name: /Add to outline/i }).count(), 0);
  assert.equal(await page.getByRole("group", { name: "Item type filters" }).count(), 0);
  assert.equal(await page.getByRole("listitem").count(), 8, "standalone mode contains songs only");
  assert.equal(await page.locator("[role=checkbox]").count(), 0, "selection controls start hidden");
  assert.equal(await page.getByRole("button", { name: "Sort library results" }).count(), 1);

  const narrowMetrics = await longTitleButton.locator("span.text-base.font-medium").evaluate((element) => {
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
  await page.screenshot({ path: resolve(screenshotDir, "song-library-row-actions-390.png"), fullPage: true });
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "View song details for Amazing Grace" }).click();
  await page.getByRole("heading", { name: "Song details" }).waitFor();
  await page.getByText("Amazing grace, how sweet the sound").waitFor();
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(screenshotDir, "song-library-details-lyrics-390.png"), fullPage: true });
  const arrangementSelect = page.getByRole("combobox", { name: /Arrangement/i });
  if (await arrangementSelect.count()) {
    await arrangementSelect.click();
    await page.getByRole("option", { name: "Acoustic" }).click();
    await page.getByText(/quiet acoustic arrangement/).waitFor();
    await page.screenshot({ path: resolve(screenshotDir, "song-library-details-acoustic-390.png"), fullPage: true });
  }
  await page.getByRole("tab", { name: "Resources" }).click();
  await page.getByRole("link", { name: "Arrangement video" }).waitFor();
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(screenshotDir, "song-library-details-resources-390.png"), fullPage: true });
  await page.getByRole("tab", { name: "Details" }).click();
  await page.getByText("John Newton").waitFor();
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(screenshotDir, "song-library-details-metadata-390.png"), fullPage: true });

  const drawerAttachButton = page.getByRole("button", { name: "Add to service plan" });
  await drawerAttachButton.click();
  const nestedAttachDialog = page.getByRole("dialog", { name: /Add Amazing Grace to a service plan/ });
  await nestedAttachDialog.getByRole("combobox", { name: "Add to section:" }).waitFor();
  assert.equal(await page.locator("[role=dialog]").count(), 2, "the attachment modal composes above the open details drawer");
  assert.equal(await primaryNavigation.isVisible(), false, "primary navigation stays suppressed while the nested modal is open");
  assert.equal(await page.getByTestId("primary-navigation").count(), 0, "the attachment surface removes primary navigation from the rendered stack");
  await page.screenshot({ path: resolve(screenshotDir, "song-library-details-add-to-plan-390.png"), fullPage: true });
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.screenshot({ path: resolve(screenshotDir, "song-library-details-add-to-plan-768.png"), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: resolve(screenshotDir, "song-library-details-add-to-plan-1280.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press("Escape");
  await nestedAttachDialog.waitFor({ state: "hidden" });
  await page.getByRole("heading", { name: "Song details" }).waitFor();
  assert.equal(await primaryNavigation.isVisible(), false, "closing the attachment modal leaves the details drawer focused");
  assert.equal(await page.getByTestId("primary-navigation").count(), 0, "navigation stays hidden while the details drawer remains open");
  assert.equal(await drawerAttachButton.evaluate((element) => document.activeElement === element), true, "focus returns to the details drawer action");
  await page.keyboard.press("Escape");
  await page.getByRole("heading", { name: "Song details" }).waitFor({ state: "hidden" });
  assert.equal(await page.getByTestId("primary-navigation").count(), 1, "a second Escape closes the details drawer and restores navigation");

  await page.getByRole("button", { name: "Actions for Amazing Grace" }).click();
  failNextPlanListRequest = true;
  await page.getByRole("menuitem", { name: "Add to service plan" }).click();
  const attachDialog = page.getByRole("dialog", { name: /Add Amazing Grace to a service plan/ });
  await attachDialog.getByRole("alert").waitFor();
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(screenshotDir, "song-library-plan-retry-390.png"), fullPage: true });
  await attachDialog.getByRole("button", { name: "Retry loading plans" }).click();
  await attachDialog.getByText(/Sunday Worship/).waitFor();
  await attachDialog.getByRole("combobox", { name: "Add to section:" }).waitFor();
  assert.equal(await page.getByTestId("primary-navigation").count(), 0, "navigation is hidden during row-menu plan selection");
  await page.waitForTimeout(250);
  await page.screenshot({ path: resolve(screenshotDir, "song-library-add-to-plan-390.png"), fullPage: true });
  assert.equal(await primaryNavigation.isVisible(), false, "service-plan selection suppresses primary navigation");
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.screenshot({ path: resolve(screenshotDir, "song-library-add-to-plan-768.png"), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: resolve(screenshotDir, "song-library-add-to-plan-1280.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await attachDialog.getByRole("button", { name: "Add to plan" }).click();
  await attachDialog.getByText("Song added to the service plan").waitFor();
  const attachedSong = savedPlan.sections.flatMap((section) => section.elements)
    .flatMap((element) => element.songRefs || [])
    .find((reference) => reference.songId === "responsive-song-1");
  assert(attachedSong, "the saved service plan contains a library reference to Amazing Grace");
  await attachDialog.getByRole("button", { name: "Done" }).click();
  await page.getByRole("heading", { name: "Song Library" }).waitFor();
  assert.equal(await primaryNavigation.isVisible(), true, "primary navigation returns when the modal closes");
  assert.equal(await page.getByTestId("primary-navigation").count(), 1, "primary navigation returns to the library after closing");

  await page.getByRole("button", { name: "Select" }).click();
  await page.getByRole("button", { name: "Select all" }).click();
  assert.equal(await page.getByRole("status").filter({ hasText: "8 selected" }).count(), 1);
  assert.equal(await page.getByRole("button", { name: "Delete selected (8)" }).isEnabled(), true);
  await page.screenshot({ path: resolve(screenshotDir, "song-library-bulk-selection-390.png"), fullPage: true });
  await page.getByRole("button", { name: "Clear selection" }).click();
  assert.equal(await page.getByRole("status").filter({ hasText: "0 selected" }).count(), 1);
  await page.getByRole("button", { name: "Done" }).click();

  const search = page.getByRole("textbox", { name: "Search" });
  await search.fill("santo digno");
  const spanishSong = "Santo, Santo, Santo — El Señor es bueno";
  await page.getByRole("button", { name: `View song details for ${spanishSong}` }).waitFor();
  assert.equal(await page.getByRole("status").filter({ hasText: "1 song matches your search" }).count(), 1);
  await page.getByRole("button", { name: "Show lyrics" }).click();
  await page.screenshot({ path: resolve(screenshotDir, "song-library-lyrics-search-390.png"), fullPage: true });
  await search.fill("Amazing Grace");
  const amazingGrace = page.getByRole("button", { name: "View song details for Amazing Grace" });
  await amazingGrace.waitFor();
  await amazingGrace.click();
  await page.getByRole("heading", { name: /Song details/ }).waitFor();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await search.fill("unmatched phrase");
  await page.getByText("No songs match your search.").waitFor();
  await page.screenshot({ path: resolve(screenshotDir, "song-library-no-results-390.png"), fullPage: true });
  await page.getByRole("listitem").filter({ hasText: "No songs match your search." })
    .getByRole("button", { name: "Clear search" }).click();
  await page.getByRole("button", { name: `View song details for ${longTitle}` }).waitFor();
  await search.fill("Amazing Grace");
  await page.getByRole("button", { name: "View song details for Amazing Grace" }).waitFor();
  await page.screenshot({ path: resolve(screenshotDir, "song-library-title-search-390.png"), fullPage: true });
  await search.fill("Chris Tomlin");
  await page.getByRole("button", { name: "View song details for Amazing Grace" }).waitFor();
  await page.screenshot({ path: resolve(screenshotDir, "song-library-artist-search-390.png"), fullPage: true });
  await search.fill("");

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

  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, "landscape library does not overflow");
  await page.screenshot({ path: resolve(screenshotDir, "song-library-landscape-844x390.png"), fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("http://127.0.0.1:3116/e2e/song-library-responsive-fixture.html?empty=1");
  await page.getByText("No songs in your library yet.").waitFor();
  await page.screenshot({ path: resolve(screenshotDir, "song-library-empty-390.png"), fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("http://127.0.0.1:3116/e2e/song-library-responsive-fixture.html?access=view");
  await page.getByText("Read-only access. You can browse song details; editing is unavailable.").waitFor();
  assert.equal(await page.getByRole("link", { name: "Create song" }).count(), 0);
  await page.getByRole("button", { name: `View song details for ${longTitle}` }).waitFor();
  await page.getByRole("button", { name: `Actions for ${longTitle}` }).click();
  assert.equal(await page.getByRole("menuitem", { name: "Add to service plan" }).count(), 1, "service-plan access remains available to a read-only song user");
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

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("http://127.0.0.1:3116/e2e/song-library-responsive-fixture.html?create=1");
  await page.getByRole("textbox").first().waitFor({ timeout: 5000 });
  await page.screenshot({ path: resolve(screenshotDir, "song-library-create-manual-390.png"), fullPage: true });
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.screenshot({ path: resolve(screenshotDir, "song-library-create-manual-768.png"), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: resolve(screenshotDir, "song-library-create-manual-1280.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.setViewportSize({ width: 390, height: 500 });
  await page.screenshot({ path: resolve(screenshotDir, "song-library-create-short-390x500.png"), fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel("TXT song file").setInputFiles({
    name: "fixture-song.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Title: Fixture TXT Song\nArtist: Fixture Artist\nVerse 1\nWords for review\nCCLI Song # 12345", "utf8"),
  });
  await page.getByRole("region", { name: "Review TXT import" }).waitFor();
  await page.screenshot({ path: resolve(screenshotDir, "song-library-create-txt-review-390.png"), fullPage: true });

  await page.goto("http://127.0.0.1:3116/e2e/song-library-responsive-fixture.html?create=1");
  await page.getByRole("textbox").first().fill("Test Song");
  await page.getByRole("button", { name: "Find lyrics online" }).click();
  await page.getByRole("heading", { name: "Choose song" }).waitFor();
  await page.getByRole("button", { name: "Use Lyrics" }).first().waitFor();
  await page.screenshot({ path: resolve(screenshotDir, "song-library-create-online-results-390.png"), fullPage: true });
  await page.getByRole("button", { name: "View lyrics" }).first().click();
  await page.getByRole("dialog").getByText("First result lyrics").waitFor();
  await page.waitForTimeout(350);
  await page.screenshot({ path: resolve(screenshotDir, "song-library-create-online-preview-390.png"), fullPage: true });

  await page.goto("http://127.0.0.1:3116/e2e/song-library-responsive-fixture.html?create=1");
  await page.getByRole("textbox").first().fill("Amazing Grace");
  await page.getByRole("button", { name: "Create and attach" }).click();
  await page.getByRole("region", { name: "Possible duplicate songs" }).waitFor();
  await page.screenshot({ path: resolve(screenshotDir, "song-library-create-duplicate-review-390.png"), fullPage: true });

  await page.goto("http://127.0.0.1:3116/e2e/song-library-responsive-fixture.html?create=1");
  await page.getByRole("textbox").first().fill("Recovered browser draft");
  await page.getByLabel("Lyrics:").fill("Draft lyrics remain available after this browser session restarts.");
  await page.getByRole("status").filter({ hasText: "Draft saved on this device." }).waitFor();
  await page.reload();
  await page.getByRole("status").filter({ hasText: "Unfinished song draft restored." }).waitFor();
  await page.screenshot({ path: resolve(screenshotDir, "song-library-create-resumed-draft-390.png"), fullPage: true });

  const benchmarkStart = performance.now();
  await page.goto("http://127.0.0.1:3116/e2e/song-library-responsive-fixture.html?large=2000");
  await page.getByRole("button", { name: "Sort library results" }).waitFor();
  const largeLibraryReadyMs = Math.round(performance.now() - benchmarkStart);
  const searchStart = performance.now();
  await page.getByRole("textbox", { name: "Search songs:" }).fill("Synthetic Song 2000");
  await page.getByRole("button", { name: "View song details for Synthetic Song 2000" }).waitFor();
  const largeLibrarySearchMs = Math.round(performance.now() - searchStart);
  console.log(`Synthetic 2,008-song library ready in ${largeLibraryReadyMs}ms; last-song search took ${largeLibrarySearchMs}ms (browser fixture, not a device benchmark).`);
  assert.deepEqual(pageErrors, [], "responsive library fixture has no browser errors");
  console.log(`PASS responsive Song Library at 320, 360, 390, 430, 768, 1024, and 1440px; search, details, read-only access, and controller behavior verified. Screenshots: ${screenshotDir}`);
} finally {
  await browser.close();
  await server.close();
}
