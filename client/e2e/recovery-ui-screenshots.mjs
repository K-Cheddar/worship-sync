import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

const clientDirectory = resolve(import.meta.dirname, "..");
const screenshotDirectory = resolve(clientDirectory, "..", "test-results", "recovery-ui");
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
  const desktopProgress = desktop.getByRole("progressbar");
  await desktopProgress.waitFor();
  assert.equal(await desktopProgress.getAttribute("aria-valuenow"), "121");
  assert.equal(await desktopProgress.getAttribute("aria-valuemax"), "180");
  await desktop.screenshot({ path: resolve(screenshotDirectory, "desktop-recovery-progress.png"), fullPage: true });

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true });
  await mobile.goto(`http://127.0.0.1:${address.port}/e2e/recovery-ui-preview.html?mode=banner`);
  const banner = mobile.getByTestId("content-database-recovery-deferred-banner");
  await banner.waitFor();
  assert.equal(await banner.evaluate((element) => getComputedStyle(element).position), "relative");
  assert.equal(await mobile.getByTestId("preview-toolbar").isVisible(), true);
  const bannerHeight = await banner.evaluate((element) => element.getBoundingClientRect().height);
  assert.ok(bannerHeight < 136, `mobile banner is too tall: ${bannerHeight}px`);
  await mobile.screenshot({ path: resolve(screenshotDirectory, "mobile-deferred-banner.png"), fullPage: true });
  await banner.getByText("More details").click();
  assert.match(await banner.innerText(), /134,498 repeated entries/);
  console.log(JSON.stringify({
    screenshots: [
      resolve(screenshotDirectory, "desktop-recovery-progress.png"),
      resolve(screenshotDirectory, "mobile-deferred-banner.png"),
    ],
    desktopProgress: "121/180",
    mobileBannerHeight: `${bannerHeight}px`,
    toolbarVisible: true,
  }, null, 2));
} finally {
  if (browser) await browser.close().catch(() => undefined);
  await vite.close();
}
