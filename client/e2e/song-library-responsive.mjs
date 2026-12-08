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
const controllerScreenshotDir = resolve(root, "e2e/visual-review/controller-editor");
const waitForOpenDialog = (page) => page.waitForFunction(() => {
  const dialogs = Array.from(document.querySelectorAll(
    '[data-slot="dialog-content"][data-state="open"], [data-slot="sheet-content"][data-state="open"]',
  ));
  const dialog = dialogs.at(-1);
  return Boolean(dialog && Number(getComputedStyle(dialog).opacity) >= 0.99);
});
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
await mkdir(controllerScreenshotDir, { recursive: true });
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
  const controllerSearch = page.getByRole("textbox").first();
  await controllerSearch.fill("Welcome slides");
  await page.getByText("Welcome slides").waitFor();
  assert.equal(await page.getByText("Welcome slides").count(), 1);
  await controllerSearch.fill("Five minute timer");
  await page.getByText("Five minute timer").waitFor();
  assert.equal(await page.getByText("Five minute timer").count(), 1);
  await page.getByRole("button", { name: "Clear search" }).click();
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

  const editorContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const editorPage = await editorContext.newPage();
  editorPage.on("pageerror", (error) => pageErrors.push(error.message));
  const editorOpenStartedAt = performance.now();
  await editorPage.goto("http://127.0.0.1:3116/e2e/song-library-responsive-fixture.html?editor=1");
  await editorPage.getByRole("tab", { name: "Lyrics" }).waitFor();
  const editorOpenMs = Math.round(performance.now() - editorOpenStartedAt);
  assert.equal(await editorPage.getByRole("tab").count(), 3, "mobile editor has Lyrics, Order, and Preview areas");
  assert.equal(await editorPage.getByText("Grace for Every Season", { exact: true }).count(), 1);
  const verseLyrics = editorPage.getByRole("textbox", { name: "Lyrics for Verse 1" });
  await verseLyrics.waitFor();
  await editorPage.screenshot({ path: resolve(screenshotDir, "song-editor-lyrics-390.png"), fullPage: true });

  const typingStartedAt = performance.now();
  await verseLyrics.fill("When morning breaks across the hills,\nYour mercy meets us where we are.\n\nSe\u00f1or, tu gracia nos sostiene;\nYour kindness carries every heart.\n\nA longer second verse keeps the mobile editor comfortable for extended lyrics.\nLine breaks and multilingual words remain intact while the section is edited.");
  await editorPage.getByText("Unsaved changes", { exact: true }).waitFor();
  const typingResponseMs = Math.round(performance.now() - typingStartedAt);
  await editorPage.getByText("Draft saved on this device", { exact: true }).waitFor();
  await editorPage.setViewportSize({ width: 390, height: 500 });
  await editorPage.screenshot({ path: resolve(screenshotDir, "song-editor-keyboard-visible-390x500.png"), fullPage: true });
  assert.equal(await editorPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, "lyrics editor does not create horizontal overflow in a keyboard-reduced viewport");
  await editorPage.setViewportSize({ width: 390, height: 844 });

  await editorPage.getByRole("tab", { name: "Order" }).click();
  const firstChorus = editorPage.getByRole("button", { name: "Reorder Chorus, occurrence 1" });
  const secondChorus = editorPage.getByRole("button", { name: "Reorder Chorus, occurrence 2" });
  await firstChorus.waitFor();
  await secondChorus.waitFor();
  assert.equal(await editorPage.getByText(/Chorus occurrence \d/).count(), 0, "repeated sections do not add visible explanatory rows");
  await editorPage.screenshot({ path: resolve(screenshotDir, "song-editor-order-repeated-chorus-390.png"), fullPage: true });
  assert.equal(await secondChorus.getAttribute("aria-roledescription"), "sortable", "the whole row exposes an accessible sortable control");
  const secondChorusBounds = await secondChorus.boundingBox();
  const bridgeBounds = await editorPage.getByRole("button", { name: "Reorder Bridge, occurrence 1" }).boundingBox();
  assert(secondChorusBounds && bridgeBounds, "sortable song order rows are visible for pointer dragging");
  await editorPage.mouse.move(secondChorusBounds.x + secondChorusBounds.width / 2, secondChorusBounds.y + secondChorusBounds.height / 2);
  await editorPage.mouse.down();
  await editorPage.mouse.move(bridgeBounds.x + bridgeBounds.width / 2, bridgeBounds.y + bridgeBounds.height / 2, { steps: 8 });
  await editorPage.mouse.up();
  await editorPage.waitForFunction(() => {
    const rowNames = Array.from(document.querySelectorAll("#song-sections-list > li"))
      .map((row) => row.querySelector("button[aria-roledescription='sortable']")?.textContent?.trim());
    return JSON.stringify(rowNames) === JSON.stringify(["Verse 1", "Chorus", "Bridge", "Chorus"]);
  });
  assert.equal(
    await editorPage.getByRole("button", { name: "Reorder Verse 1, occurrence 1" }).getAttribute("aria-current"),
    "step",
    "sorting a different occurrence keeps the selected section selected",
  );
  const orderRows = editorPage.locator("#song-sections-list > li");
  assert.deepEqual(await orderRows.locator("button[aria-roledescription='sortable']").allTextContents(), [
    "Verse 1", "Chorus", "Bridge", "Chorus",
  ], "pointer sorting moves only the selected repeated occurrence");
  await editorPage.screenshot({ path: resolve(screenshotDir, "song-editor-order-reordered-390.png"), fullPage: true });
  await editorPage.getByRole("button", { name: "Reorder Verse 1, occurrence 1" }).click();
  await editorPage.getByRole("button", { name: "Remove Chorus, occurrence 2 from song order" }).click();
  assert.equal(await editorPage.getByRole("button", { name: "Reorder Verse 1, occurrence 1" }).getAttribute("aria-current"), "step", "removing another occurrence preserves the selected row");
  await editorPage.getByRole("tab", { name: "Lyrics" }).click();
  assert.equal(await editorPage.getByRole("textbox", { name: "Lyrics for Chorus" }).count(), 1, "removing an order occurrence keeps the underlying chorus lyrics");

  await editorPage.getByRole("button", { name: "Manage arrangements" }).click();
  const arrangementManager = editorPage.getByRole("dialog", { name: "Manage arrangements" });
  await arrangementManager.waitFor();
  await waitForOpenDialog(editorPage);
  await editorPage.screenshot({ path: resolve(screenshotDir, "song-editor-arrangements-390.png"), fullPage: true });
  await arrangementManager.getByRole("button", { name: "Rename Acoustic" }).click();
  await arrangementManager.getByRole("textbox", { name: /Arrangement name/ }).fill("Acoustic Gathering");
  await arrangementManager.getByRole("button", { name: "Save arrangement name for Acoustic" }).click();
  await arrangementManager.getByText("Acoustic Gathering", { exact: true }).waitFor();
  await arrangementManager.getByRole("button", { name: "Set as default" }).first().click();
  await editorPage.screenshot({ path: resolve(screenshotDir, "song-editor-arrangement-default-390.png"), fullPage: true });
  await arrangementManager.getByRole("button", { name: "New" }).click();
  const createArrangement = editorPage.getByRole("dialog", { name: "Create arrangement" });
  await createArrangement.getByRole("textbox", { name: /Arrangement name/ }).fill("Quiet Service");
  await createArrangement.getByLabel("Paste lyrics").fill("Verse 1\nQuiet service lyrics.");
  await createArrangement.getByRole("button", { name: "Create arrangement" }).click();
  await editorPage.getByRole("dialog", { name: "Create arrangement" }).waitFor({ state: "hidden" });
  await editorPage.getByText(/Editing a non-default arrangement.*Default: Acoustic Gathering/).waitFor();

  const editorArrangementSelect = editorPage.getByRole("combobox", { name: "Arrangement to edit" });
  const arrangementSwitchStartedAt = performance.now();
  await editorArrangementSelect.click();
  await editorPage.getByRole("option", { name: /Acoustic Gathering/ }).click();
  await editorPage.getByText(/Editing a non-default arrangement.*Default: Acoustic Gathering/).waitFor({ state: "hidden" });
  const arrangementSwitchMs = Math.round(performance.now() - arrangementSwitchStartedAt);
  await editorPage.getByRole("tab", { name: "Lyrics" }).click();
  await editorPage.getByRole("textbox", { name: "Lyrics for Verse 1" }).click();
  const previewStartedAt = performance.now();
  await editorPage.getByRole("tab", { name: "Preview" }).click();
  await editorPage.getByText(/Preview only.*not live output/).waitFor();
  const previewReadyMs = Math.round(performance.now() - previewStartedAt);
  await editorPage.screenshot({ path: resolve(screenshotDir, "song-editor-preview-390.png"), fullPage: true });

  await editorPage.getByRole("tab", { name: "Lyrics" }).click();
  await editorPage.getByRole("button", { name: "Add section" }).click();
  await editorPage.getByRole("button", { name: "Import from song" }).click();
  await editorPage.getByRole("dialog", { name: "Import sections from song" }).waitFor();
  await waitForOpenDialog(editorPage);
  await editorPage.screenshot({ path: resolve(screenshotDir, "song-editor-import-sections-390.png"), fullPage: true });
  await editorPage.keyboard.press("Escape");

  for (const width of [320, 360, 390, 430, 768, 1024, 1440]) {
    await editorPage.setViewportSize({ width, height: 900 });
    await editorPage.waitForTimeout(100);
    const overflow = await editorPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow, false, `song editor does not overflow at ${width}px`);
    assert.equal(await editorPage.getByRole("tab", { name: "Lyrics" }).count(), width < 1024 ? 1 : 0, `editor layout responds to available width at ${width}px`);
    await editorPage.screenshot({ path: resolve(screenshotDir, `song-editor-${width}.png`), fullPage: true });
  }
  await editorPage.setViewportSize({ width: 844, height: 390 });
  await editorPage.screenshot({ path: resolve(screenshotDir, "song-editor-landscape-844x390.png"), fullPage: true });

  await editorPage.setViewportSize({ width: 390, height: 844 });
  await editorPage.getByRole("button", { name: "Close lyrics editor" }).click();
  const unsavedDialog = editorPage.getByRole("dialog", { name: "Unsaved changes" });
  await unsavedDialog.waitFor();
  await waitForOpenDialog(editorPage);
  const dialogLayers = await editorPage.evaluate(() => ({
    dialogOwner: Number.parseInt(getComputedStyle(
      document.querySelector("[data-slot=dialog-content]").closest("[data-testid=lyrics-editor-overlay-host]"),
    ).zIndex, 10),
    editor: Number.parseInt(getComputedStyle(
      document.querySelector("#controller-main > div:not([data-testid=lyrics-editor-overlay-host])"),
    ).zIndex, 10),
  }));
  assert(dialogLayers.dialogOwner > dialogLayers.editor, "the editor-owned dialog host stacks above the editor surface");
  await editorPage.screenshot({ path: resolve(screenshotDir, "song-editor-unsaved-confirmation-390.png"), fullPage: true });
  await unsavedDialog.getByRole("button", { name: "Save draft and close" }).click();
  await editorPage.waitForTimeout(300);
  await editorPage.screenshot({ path: resolve(screenshotDir, "song-editor-after-draft-close-390.png"), fullPage: true });
  await editorPage.getByRole("button", { name: "Reopen lyrics editor" }).waitFor();
  await editorPage.getByRole("button", { name: "Reopen lyrics editor" }).click();
  const recoveryPicker = editorPage.getByRole("dialog", { name: "Unfinished song edits found" });
  await recoveryPicker.waitFor();
  await waitForOpenDialog(editorPage);
  await editorPage.screenshot({ path: resolve(screenshotDir, "song-editor-recovery-picker-390.png"), fullPage: true });
  await recoveryPicker.getByRole("button", { name: "Restore draft" }).click();
  await recoveryPicker.waitFor({ state: "hidden" });
  await editorPage.getByRole("textbox", { name: "Lyrics for Verse 1" }).waitFor();

  await editorPage.setViewportSize({ width: 390, height: 844 });
  await editorPage.getByRole("button", { name: "Save", exact: true }).click();
  await editorPage.getByText("Saved on this device", { exact: true }).waitFor();
  await editorPage.screenshot({ path: resolve(screenshotDir, "song-editor-recovery-save-result-390.png"), fullPage: true });
  await editorPage.screenshot({ path: resolve(screenshotDir, "song-editor-saved-local-390.png"), fullPage: true });
  await editorContext.close();

  const delayedContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const delayedPage = await delayedContext.newPage();
  delayedPage.on("pageerror", (error) => pageErrors.push(error.message));
  await delayedPage.goto("http://127.0.0.1:3116/e2e/song-library-responsive-fixture.html?editor=1&save=delay");
  await delayedPage.getByRole("textbox", { name: "Lyrics for Verse 1" }).fill("Delayed save remains editable and protected.");
  await delayedPage.getByRole("button", { name: "Save", exact: true }).click();
  const pendingSaveButton = delayedPage.getByRole("button", { name: "Saving", exact: true });
  await pendingSaveButton.waitFor();
  assert.equal(await pendingSaveButton.isDisabled(), true, "pending save cannot be submitted again");
  assert.equal(await delayedPage.getByRole("textbox", { name: "Lyrics for Verse 1" }).isDisabled(), true, "lyrics stay fixed to the save snapshot while it is pending");
  await delayedPage.screenshot({ path: resolve(screenshotDir, "song-editor-saving-390.png"), fullPage: true });
  await delayedPage.getByText("Saved on this device", { exact: true }).waitFor();
  await delayedContext.close();

  const offlineContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const offlinePage = await offlineContext.newPage();
  offlinePage.on("pageerror", (error) => pageErrors.push(error.message));
  await offlinePage.goto("http://127.0.0.1:3116/e2e/song-library-responsive-fixture.html?editor=1&sync=retrying");
  await offlineContext.setOffline(true);
  await offlinePage.getByRole("textbox", { name: "Lyrics for Verse 1" }).fill("Offline local edits remain available and can be saved.");
  await offlinePage.getByRole("button", { name: "Save", exact: true }).click();
  await offlinePage.getByText("Saved on this device", { exact: true }).waitFor();
  await offlinePage.getByText(/Workspace sync is reconnecting/).waitFor();
  await offlinePage.screenshot({ path: resolve(screenshotDir, "song-editor-offline-local-save-390.png"), fullPage: true });
  await offlineContext.close();

  const failureContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const failurePage = await failureContext.newPage();
  failurePage.on("pageerror", (error) => pageErrors.push(error.message));
  await failurePage.goto("http://127.0.0.1:3116/e2e/song-library-responsive-fixture.html?editor=1&save=local-failure");
  await failurePage.getByRole("textbox", { name: "Lyrics for Verse 1" }).fill("Failed local writes keep the protected work open.");
  await failurePage.getByRole("button", { name: "Save", exact: true }).click();
  await failurePage.getByRole("alert").waitFor();
  await failurePage.getByText("Draft saved on this device", { exact: true }).waitFor();
  await failurePage.screenshot({ path: resolve(screenshotDir, "song-editor-save-failure-390.png"), fullPage: true });
  await failureContext.close();

  const conflictContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const conflictPage = await conflictContext.newPage();
  conflictPage.on("pageerror", (error) => pageErrors.push(error.message));
  await conflictPage.goto("http://127.0.0.1:3116/e2e/song-library-responsive-fixture.html?editor=1&save=conflict");
  await conflictPage.getByRole("textbox", { name: "Lyrics for Verse 1" }).fill("Local words stay available after a conflict.");
  await conflictPage.getByRole("button", { name: "Save", exact: true }).click();
  const conflictReview = conflictPage.getByRole("dialog", { name: "Another edit changed this song" });
  await conflictReview.waitFor();
  await waitForOpenDialog(conflictPage);
  await conflictPage.getByRole("button", { name: "Load current version" }).click();
  await conflictReview.getByText(/Loaded revision/).waitFor();
  await waitForOpenDialog(conflictPage);
  await conflictPage.screenshot({ path: resolve(screenshotDir, "song-editor-conflict-review-390.png"), fullPage: true });
  assert.equal(await conflictReview.getByRole("button", { name: "Keep editing my draft" }).count(), 1);
  await conflictReview.getByRole("button", { name: "Keep editing my draft" }).click();
  assert.equal(await conflictPage.getByRole("textbox", { name: "Lyrics for Verse 1" }).inputValue(), "Local words stay available after a conflict.", "conflict review preserves the local draft");
  await conflictContext.close();

  const controllerPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  controllerPage.on("pageerror", (error) => pageErrors.push(error.message));
  await controllerPage.goto("http://127.0.0.1:3116/e2e/song-library-responsive-fixture.html?controller-editor=1&access=full");
  const controllerEditorSurface = controllerPage.getByTestId("lyrics-editor-surface");
  const controllerToolbar = controllerPage.getByTestId("controller-toolbar-region");
  await controllerEditorSurface.waitFor();
  await controllerPage.getByRole("button", { name: /Reorder Bridge for the Long Responsive Song Order Preview/ }).waitFor();
  assert.equal(await controllerToolbar.getAttribute("class"), "hidden", "the presentation controller toolbar is hidden while its lyrics editor is open");

  const desktopOrderRow = controllerPage.getByRole("button", { name: /Reorder Bridge for the Long Responsive Song Order Preview/ });
  const desktopSectionName = desktopOrderRow.locator("[title='Bridge for the Long Responsive Song Order Preview']");
  const desktopNameBounds = await desktopSectionName.boundingBox();
  assert(desktopNameBounds && desktopNameBounds.width >= 80, "the desktop sidebar gives a long section name useful readable width");
  const desktopPanelBounds = await controllerEditorSurface.boundingBox();
  assert(desktopPanelBounds && desktopPanelBounds.y === 0 && desktopPanelBounds.height >= 890, "the controller editor fills the desktop viewport after the toolbar is removed");
  await controllerPage.screenshot({ path: resolve(controllerScreenshotDir, "controller-editor-desktop-1440x900.png") });

  await controllerPage.setViewportSize({ width: 390, height: 844 });
  await controllerPage.getByRole("tab", { name: "Lyrics" }).waitFor();
  assert.equal(await controllerPage.getByRole("button", { name: "Reorder Chorus, occurrence 1" }).count(), 0, "mobile begins focused on lyrics rather than order rows");
  await controllerPage.screenshot({ path: resolve(controllerScreenshotDir, "controller-editor-lyrics-390x844.png") });
  await controllerPage.getByRole("combobox", { name: "Arrangement to edit" }).click();
  await controllerPage.getByRole("option", { name: /Acoustic/ }).click();
  await controllerPage.getByRole("button", { name: "Manage arrangements" }).click();
  const controllerArrangementManager = controllerPage.getByRole("dialog", { name: "Manage arrangements" });
  await controllerArrangementManager.waitFor();
  await waitForOpenDialog(controllerPage);
  await controllerPage.screenshot({ path: resolve(controllerScreenshotDir, "controller-editor-arrangements-390x844.png") });
  await controllerPage.keyboard.press("Escape");
  await controllerPage.getByRole("combobox", { name: "Arrangement to edit" }).click();
  await controllerPage.getByRole("option", { name: /Original/ }).click();
  await controllerPage.getByRole("tab", { name: "Order" }).click();
  await controllerPage.getByRole("button", { name: "Reorder Chorus, occurrence 1" }).waitFor();
  await controllerPage.getByRole("button", { name: "Reorder Chorus, occurrence 2" }).waitFor();
  await controllerPage.screenshot({ path: resolve(controllerScreenshotDir, "controller-editor-order-390x844.png") });

  for (const { width, height, screenshot } of [
    { width: 320, height: 844, screenshot: "controller-editor-320x844.png" },
    { width: 768, height: 1024, screenshot: "controller-editor-tablet-768x1024.png" },
    { width: 844, height: 390, screenshot: "controller-editor-landscape-844x390.png" },
    { width: 1440, height: 900, screenshot: null },
  ]) {
    await controllerPage.setViewportSize({ width, height });
    await controllerPage.waitForTimeout(100);
    assert.equal(await controllerPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, `controller editor has no horizontal overflow at ${width}x${height}`);
    assert.equal(await controllerToolbar.getAttribute("class"), "hidden", `controller toolbar stays hidden at ${width}x${height}`);
    if (width < 1024) {
      await controllerPage.getByRole("tab", { name: "Lyrics" }).waitFor();
    }
    if (screenshot) {
      await controllerPage.screenshot({ path: resolve(controllerScreenshotDir, screenshot) });
    }
  }
  await controllerPage.setViewportSize({ width: 390, height: 500 });
  await controllerPage.getByRole("tab", { name: "Order" }).click();
  await controllerPage.screenshot({ path: resolve(controllerScreenshotDir, "controller-editor-keyboard-390x500.png") });
  assert.equal(await controllerPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, "the controller editor remains usable in a keyboard-reduced viewport");

  const controllerStateProbe = controllerPage.getByTestId("controller-editor-state");
  const stateBeforeClose = JSON.parse(await controllerStateProbe.textContent());
  await controllerPage.getByRole("button", { name: "Close lyrics editor" }).click();
  await controllerEditorSurface.waitFor({ state: "hidden" });
  await controllerPage.waitForFunction(() => !document.querySelector("[data-testid=controller-toolbar-region]")?.classList.contains("hidden"));
  const stateAfterClose = JSON.parse(await controllerStateProbe.textContent());
  assert.deepEqual(stateAfterClose, {
    ...stateBeforeClose,
    isLyricsEditorOpen: false,
  }, "closing the editor restores the toolbar without changing the selected item or live output flags");
  assert.equal(await controllerPage.getByTestId("controller-toolbar-region").isVisible(), true, "the controller toolbar returns immediately after close");
  const restoredToolbarText = await controllerToolbar.innerText();
  assert(restoredToolbarText.includes("Configurations"), "the restored production toolbar controls render after the editor closes");
  assert(!restoredToolbarText.includes("This section could not load"), "the restored toolbar does not show its error fallback");
  await controllerPage.screenshot({ path: resolve(controllerScreenshotDir, "controller-toolbar-restored-1440x900.png") });
  await controllerPage.close();

  console.log(`Editor fixture timings: open ${editorOpenMs}ms, typing state ${typingResponseMs}ms, arrangement switch ${arrangementSwitchMs}ms, preview ready ${previewReadyMs}ms (headless Chromium fixture; not a device benchmark).`);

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
