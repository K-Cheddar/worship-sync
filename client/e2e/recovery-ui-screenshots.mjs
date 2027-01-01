import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

const clientDirectory = resolve(import.meta.dirname, "..");
const screenshotDirectory = resolve(clientDirectory, "..", "test-results", "recovery-ui");
mkdirSync(screenshotDirectory, { recursive: true });
const vite = await createServer({
  configFile: resolve(clientDirectory, "vite.config.ts"),
  mode: "production",
  root: clientDirectory,
  server: { host: "127.0.0.1", port: 0, strictPort: false, https: false },
});
let browser;
try {
  await vite.listen();
  const address = vite.httpServer.address();
  assert.ok(address && typeof address === "object");
  browser = await chromium.launch({ headless: true });
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await desktop.goto(`http://127.0.0.1:${address.port}/e2e/recovery-ui-preview.html?mode=progress&stage=checking`);
  assert.equal(await desktop.getByRole("heading", { name: "Restoring sync" }).count(), 1);
  assert.equal(await desktop.getByRole("heading", { name: "Getting WorshipSync ready" }).count(), 0);
  const desktopProgress = desktop.getByRole("progressbar");
  await desktopProgress.waitFor();
  assert.equal(await desktopProgress.getAttribute("aria-valuenow"), "121");
  assert.equal(await desktopProgress.getAttribute("aria-valuemax"), "180");
  await desktop.screenshot({ path: resolve(screenshotDirectory, "desktop-recovery-progress.png"), fullPage: true });

  const desktopBannerPage = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await desktopBannerPage.goto(`http://127.0.0.1:${address.port}/e2e/recovery-ui-preview.html?mode=banner`);
  const desktopBanner = desktopBannerPage.getByTestId("content-database-recovery-deferred-banner");
  await desktopBanner.waitFor();
  await desktopBannerPage.screenshot({ path: resolve(screenshotDirectory, "desktop-deferred-banner.png"), fullPage: true });

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true });
  await mobile.goto(`http://127.0.0.1:${address.port}/e2e/recovery-ui-preview.html?mode=banner`);
  const banner = mobile.getByTestId("content-database-recovery-deferred-banner");
  await banner.waitFor();
  assert.equal(await banner.evaluate((element) => getComputedStyle(element).position), "relative");
  assert.equal(await mobile.getByTestId("preview-toolbar").isVisible(), true);
  const bannerHeight = await banner.evaluate((element) => element.getBoundingClientRect().height);
  assert.ok(bannerHeight < 136, `mobile banner is too tall: ${bannerHeight}px`);
  assert.match(await banner.innerText(), /Sync paused/);
  assert.match(await banner.innerText(), /WorshipSync needs to fix an issue on this device before your changes can sync\./);
  assert.match(await banner.innerText(), /Fix sync/);
  assert.deepEqual(await banner.locator("p").allInnerTexts(), [
    "Sync paused",
    "WorshipSync needs to fix an issue on this device before your changes can sync.",
  ]);
  assert.doesNotMatch(await banner.innerText(), /More details|health finding|single-context-prerequisite|revision|duplicate|metadata/i);
  assert.equal(await banner.locator("details, summary").count(), 0);
  await mobile.screenshot({ path: resolve(screenshotDirectory, "mobile-deferred-banner.png"), fullPage: true });
  await banner.getByRole("button", { name: "Fix sync" }).click();
  const dialog = mobile.getByRole("dialog");
  await dialog.waitFor({ state: "visible" });
  assert.equal(await dialog.isVisible(), true);
  assert.match(await dialog.innerText(), /Fix synchronization/);
  assert.match(await dialog.innerText(), /WorshipSync needs to repair how content is stored on this device\./);
  assert.match(await dialog.innerText(), /Save any unfinished work and close any other open WorshipSync tabs or windows before continuing\./);
  await mobile.screenshot({ path: resolve(screenshotDirectory, "mobile-fix-sync-confirmation.png"), fullPage: true, animations: "disabled" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "detached" });
  assert.equal(await mobile.getByTestId("preview-toolbar").isVisible(), true);
  assert.equal(await mobile.getByRole("button", { name: "Fix sync" }).isEnabled(), true);
  console.log(JSON.stringify({
    screenshots: [
      resolve(screenshotDirectory, "desktop-recovery-progress.png"),
      resolve(screenshotDirectory, "desktop-deferred-banner.png"),
      resolve(screenshotDirectory, "mobile-deferred-banner.png"),
      resolve(screenshotDirectory, "mobile-fix-sync-confirmation.png"),
    ],
    desktopProgress: "121/180",
    mobileBannerHeight: `${bannerHeight}px`,
    toolbarVisibleAfterCancel: true,
  }, null, 2));
} finally {
  if (browser) await browser.close().catch(() => undefined);
  await vite.close();
}
