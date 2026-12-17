import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build, preview } from "vite";
import react from "@vitejs/plugin-react";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "../../node_modules/playwright");
const root = process.cwd();
const buildDirectory = await mkdtemp(join(tmpdir(), "worshipsync-replacement-candidates-"));
const screenshotDirectory = resolve(root, "../docs/images");
await mkdir(screenshotDirectory, { recursive: true });

const viteOptions = {
  configFile: false,
  root,
  logLevel: "error",
  plugins: [react()],
  resolve: { alias: { "@": resolve(root, "src") } },
  build: {
    outDir: join(buildDirectory, "dist"),
    emptyOutDir: true,
    rollupOptions: {
      input: resolve(root, "e2e/schedule-replacement-candidates-fixture.html"),
    },
  },
};

let server;
let browser;
try {
  await build(viteOptions);
  server = await preview({
    ...viteOptions,
    preview: { host: "127.0.0.1", port: 3143, strictPort: true },
  });
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("http://127.0.0.1:3143/e2e/schedule-replacement-candidates-fixture.html");

  const attention = page.getByRole("region", { name: "Needs attention" });
  assert.match(await attention.innerText(), /Sunday Gathering/);
  assert.match(await attention.innerText(), /Jordan L\. declined/);
  await attention.getByRole("button", { name: "Review candidates" }).click();
  await attention.getByText(/Email available · Text available/).waitFor();
  assert.match(await attention.innerText(), /Availability not provided/);
  assert.match(await attention.innerText(), /In training/);
  assert.match(await attention.innerText(), /Text: Consent is not recorded/);
  assert.match(await attention.innerText(), /Email: Delivery is not available right now/);
  assert.match(await attention.innerText(), /Marked unavailable for this service/);
  assert.equal(await page.getByTestId("assignment-count").innerText(), "0");
  assert.equal(await page.getByTestId("notification-count").innerText(), "0");

  const responsiveMeasurements = [];
  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: width === 390 ? 900 : 1000 });
    const measurement = await page.evaluate(() => {
      const list = document.querySelector("ol[aria-label='Recommended replacement candidates for Sunday Gathering']");
      const row = list?.querySelector("li");
      const section = document.querySelector("[aria-label='Needs attention']");
      const rowRect = row?.getBoundingClientRect();
      return {
        width: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        sectionWidth: section?.getBoundingClientRect().width ?? -1,
        rowWidth: row?.clientWidth ?? -1,
        rowScrollWidth: row?.scrollWidth ?? -1,
        rowRight: rowRect?.right ?? -1,
      };
    });
    assert.ok(measurement.documentWidth <= width, "workspace should not overflow horizontally at " + width + "px");
    assert.ok(measurement.rowScrollWidth <= measurement.rowWidth + 1, "candidate details should fit at " + width + "px");
    assert.ok(measurement.rowRight <= width, "candidate actions should stay within the viewport at " + width + "px");
    responsiveMeasurements.push(measurement);
    if (width === 390 || width === 1280) {
      await page.screenshot({
        path: resolve(screenshotDirectory, "phase-4c-replacement-candidates-" + width + ".png"),
        fullPage: true,
      });
    }
  }

  await page.setViewportSize({ width: 1280, height: 1000 });
  const alexRow = attention.getByRole("list", { name: "Recommended replacement candidates for Sunday Gathering" })
    .locator("li").filter({ hasText: "Alex R." }).first();
  await alexRow.getByRole("button", { name: "Prepare text invitation" }).click();
  const smsReview = page.getByRole("dialog", { name: "Send this text message?" });
  await smsReview.waitFor();
  assert.match(await smsReview.innerText(), /Alex Rivera/);
  assert.match(await smsReview.innerText(), /Jordan Lee declined this assignment/);
  assert.equal(await page.getByTestId("notification-count").innerText(), "0", "preparing and opening review never sends");
  assert.equal(await page.getByTestId("assignment-count").innerText(), "0", "preparing an invitation never assigns");
  await smsReview.getByRole("button", { name: "Cancel" }).click();
  await smsReview.waitFor({ state: "detached" });
  assert.match(await attention.innerText(), /invitation is ready for review/i);
  assert.equal(await alexRow.getByRole("button", { name: "Prepare email invitation" }).isDisabled(), true,
    "the active invitation protects the vacancy from a second channel");

  await attention.getByRole("button", { name: "Review assignment" }).click();
  const assignmentPicker = page.getByRole("dialog", { name: "Assignment picker fixture" });
  await assignmentPicker.waitFor();
  assert.match(await assignmentPicker.innerText(), /Taylor.*No assignment has been made/);
  await assignmentPicker.getByRole("button", { name: "Return to schedule" }).click();
  assert.equal(await page.getByTestId("assignment-count").innerText(), "0");
  assert.equal(await page.getByTestId("notification-count").innerText(), "0");
  assert.deepEqual(errors, []);
  console.log("PASS Phase 4C candidate and SMS review fixture at 390, 768, and 1280px; explicit preparation opens the real SMS confirmation dialog; cancel leaves the vacancy unassigned and unsent");
  console.log(JSON.stringify({ screenshots: screenshotDirectory, responsiveMeasurements }, null, 2));
} finally {
  await browser?.close();
  await server?.close();
  await rm(buildDirectory, { recursive: true, force: true });
}
