import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { build, preview } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || "playwright");
const root = process.cwd();
const outDir = resolve(root, "node_modules/.cache/lyrics-editor-history-build");
const panelStubs = new Map([
  ["../../hooks", "import { useDispatch, useSelector } from 'react-redux'; export { useDispatch, useSelector };"],
  ["./LyricBoxes", "import React from 'react'; export default function Stub(){ return React.createElement('div'); }"],
  ["./LyricSectionTools", "import React from 'react'; export default function Stub(){ return React.createElement('div'); }"],
  ["./SongSections", "import React from 'react'; export default function Stub(){ return React.createElement('div'); }"],
  ["./SectionPreview", "import React from 'react'; export default function Stub(){ return React.createElement('div'); }"],
  ["./Arrangement", "export default function Stub(){ return null; }"],
  ["./AddSongSectionsDrawer", "export default function Stub(){ return null; }"],
]);
const viteOptions = {
  configFile: false,
  root,
  plugins: [
    {
      name: "lyrics-editor-history-fixture-stubs",
      resolveId(source, importer) {
        if (importer?.replaceAll("\\", "/").endsWith("/src/containers/ItemEditor/LyricsEditorPanel.tsx") && panelStubs.has(source)) {
          return `\0lyrics-editor-history-stub:${source}`;
        }
      },
      load(id) {
        if (!id.startsWith("\0lyrics-editor-history-stub:")) return null;
        return panelStubs.get(id.slice("\0lyrics-editor-history-stub:".length));
      },
    },
    react(),
  ],
  resolve: { alias: { "@": resolve(root, "src") } },
  build: {
    outDir,
    emptyOutDir: true,
    rollupOptions: { input: resolve(root, "e2e/lyrics-editor-history-fixture.html") },
  },
};

await build(viteOptions);
const server = await preview({
  ...viteOptions,
  preview: { host: "127.0.0.1", port: 3121, strictPort: true },
});
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto("http://127.0.0.1:3121/e2e/lyrics-editor-history-fixture.html");
  const closeButton = page.getByRole("button", { name: "Close lyrics editor" });
  const openButton = page.getByRole("button", { name: "Open editor" });
  await closeButton.waitFor();
  assert.equal(await page.evaluate(() => window.history.state.route), "base");
  assert.equal(typeof await page.evaluate(() => window.history.state.worshipSyncLyricsEditorGuard), "string");

  await page.goBack();
  await openButton.waitFor();
  await page.waitForFunction(() => window.history.state.route === "base");
  assert.equal(await closeButton.count(), 0, "real browser Back closes the clean editor");

  await page.goForward();
  await page.waitForFunction(() => typeof window.history.state.worshipSyncLyricsEditorGuard === "string");
  assert.equal(await closeButton.count(), 0, "Forward does not reopen an editor that was closed by Back");
  const guardedHistoryLength = await page.evaluate(() => window.history.length);
  await openButton.click();
  await closeButton.waitFor();
  assert.equal(await page.evaluate(() => window.history.length), guardedHistoryLength, "reopening on the guard reuses the same browser entry");
  await page.goBack();
  await openButton.waitFor();
  await page.waitForFunction(() => window.history.state.route === "base");
  assert.equal(await closeButton.count(), 0);

  await openButton.click();
  await closeButton.waitFor();
  await page.getByRole("button", { name: "Tear down editor" }).click();
  await page.waitForFunction(() => window.history.state.route === "base" && !window.history.state.worshipSyncLyricsEditorGuard);
  assert.equal(await closeButton.count(), 0, "parent teardown consumes the active guard in the real browser");

  await openButton.click();
  await closeButton.waitFor();
  await page.evaluate(() => window.history.pushState({ route: "other" }, "", "#other"));
  await page.getByRole("button", { name: "Tear down editor" }).click();
  await page.waitForFunction(() => window.history.state.route === "other");
  assert.equal(new URL(page.url()).hash, "#other", "parent teardown does not pop unrelated navigation");
  assert.deepEqual(pageErrors, []);
  console.log("PASS lyrics editor browser Back/Forward, parent teardown cleanup, guard reuse, and unrelated navigation");
} finally {
  await browser.close();
  await server.close();
}
