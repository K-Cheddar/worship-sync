import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { build, preview } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const root = process.cwd();
const fixturePath = resolve(root, "e2e/schedule-shadow-chip-layout-fixture.html");
const outDir = resolve(root, "node_modules/.cache/schedule-shadow-chip-layout");
const viteOptions = {
  configFile: false,
  root,
  plugins: [react()],
  resolve: { alias: { "@": resolve(root, "src") } },
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: { input: fixturePath },
  },
};

await build(viteOptions);
const server = await preview({
  ...viteOptions,
  preview: { host: "127.0.0.1", port: 3119, strictPort: true },
});
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 420, height: 900 } });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("http://127.0.0.1:3119/e2e/schedule-shadow-chip-layout-fixture.html");
  await page.locator("[data-schedule-shadow-chip]").first().waitFor();

  const metrics = await page.locator("[data-schedule-shadow-chip]").evaluateAll((chips) =>
    chips.map((chip) => {
      const memberLine = chip.querySelector("[data-testid='member-name-with-indicator']");
      const memberName = memberLine?.firstElementChild;
      const indicator = memberLine?.children[1];
      const kind = chip.querySelector("[data-schedule-shadow-kind]");
      const remove = chip.querySelector("[data-schedule-shadow-remove]");
      if (!memberLine || !memberName || !kind) {
        throw new Error("A chip is missing a member name or assignment type line");
      }

      const rect = (element) => {
        const bounds = element.getBoundingClientRect();
        return { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom, width: bounds.width, height: bounds.height };
      };
      return {
        layout: chip.closest("[data-layout]")?.getAttribute("data-layout"),
        testCase: chip.closest("[data-case]")?.getAttribute("data-case"),
        chip: rect(chip),
        memberLine: rect(memberLine),
        memberName: rect(memberName),
        memberNameScrolls: memberName.scrollWidth > memberName.clientWidth,
        indicator: indicator ? rect(indicator) : null,
        kind: rect(kind),
        kindScrolls: kind.scrollWidth > kind.clientWidth,
        remove: remove ? rect(remove) : null,
        title: chip.getAttribute("title"),
      };
    }),
  );

  assert.equal(metrics.length, 15, "all three layouts should render all assignment cases");
  for (const item of metrics) {
    if (!item.remove) continue;
    assert(item.remove.width >= 16 && item.remove.height >= 16, `${item.layout}/${item.testCase}: remove hit area should stay visible; got ${JSON.stringify(item.remove)}`);
    assert(item.remove.left >= item.chip.left, `${item.layout}/${item.testCase}: remove button should stay inside the chip`);
    assert(item.remove.right <= item.chip.right + 0.5, `${item.layout}/${item.testCase}: remove button should not overflow the chip`);
    assert(item.memberName.right <= item.remove.left + 0.5, `${item.layout}/${item.testCase}: member name must not overlap the remove button`);
    assert(item.kind.right <= item.remove.left + 0.5, `${item.layout}/${item.testCase}: shadow type must not overlap the remove button`);
    if (item.indicator) {
      assert(item.indicator.right <= item.memberLine.right + 0.5, `${item.layout}/${item.testCase}: You indicator should stay inside the member line`);
      assert(item.indicator.right <= item.remove.left + 0.5, `${item.layout}/${item.testCase}: You indicator must not overlap the remove button`);
    }
    assert(item.kind.top >= item.memberLine.bottom - 0.5, `${item.layout}/${item.testCase}: assignment type should sit underneath the member name`);
  }

  const longMemberCases = metrics.filter((item) =>
    ["shadow-long", "reverse-long-you"].includes(item.testCase),
  );
  assert(longMemberCases.every((item) => item.memberNameScrolls), "long member names should truncate in each narrow layout");
  const reverseLongCases = metrics.filter((item) => item.testCase === "reverse-long-you");
  assert(
    reverseLongCases
      .filter((item) => item.layout !== "board")
      .every((item) => item.kindScrolls),
    "Reverse shadow should truncate independently in the narrow grid layouts",
  );
  assert(
    metrics
      .filter((item) => item.testCase === "reverse-short" && item.layout === "standard-grid")
      .every((item) => !item.memberNameScrolls && item.kindScrolls),
    "a short member name should remain visible while the longer Reverse shadow label truncates",
  );
  assert(
    metrics
      .filter((item) => item.testCase === "shadow-long" && item.layout === "board")
      .every((item) => item.memberNameScrolls && !item.kindScrolls),
    "a long member name should truncate while the shorter Shadow label remains visible",
  );
  assert(
    metrics.filter((item) => item.testCase === "shadow-short").every((item) => item.title === "Shadow: Jo") &&
      reverseLongCases.every((item) => item.title === "Reverse shadow: Christopher Van der Meer, You"),
    "the full member and assignment type should remain discoverable in the chip tooltip",
  );

  const readOnlyChips = page.locator("[data-case='read-only'] [data-schedule-shadow-chip]");
  assert.equal(await readOnlyChips.count(), 3, "read-only assignments should render in every layout");
  assert.equal(await page.locator("[data-case='read-only'] [data-schedule-shadow-remove]").count(), 0, "read-only assignments should have no remove control");

  await page.getByRole("button", { name: "Remove Reverse shadow: Christopher Van der Meer, You" }).first().click();
  const removalCount = await page.evaluate(() => window.scheduleShadowRemovalCalls?.length || 0);
  assert.equal(removalCount, 1, "the reserved remove control should remain clickable");
  assert.deepEqual(pageErrors, [], "the browser fixture should have no runtime errors");

  console.log("Schedule shadow chip browser layout passed at 52px, 68px, and 104px across grid, transpose, and board fixtures.");
  console.log("Verified member/type truncation, You indicator containment, remove-button bounds and clickability, and read-only rendering.");
} finally {
  await browser.close();
  await server.close();
}
