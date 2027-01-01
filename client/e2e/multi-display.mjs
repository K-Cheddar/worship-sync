import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { createRequire } from "node:module";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { homedir, tmpdir } from "node:os";
import react from "@vitejs/plugin-react";
import { build } from "vite";

const clientRoot = process.cwd();
const rootRequire = createRequire(new URL("../../package.json", import.meta.url));
const clientRequire = createRequire(new URL("../package.json", import.meta.url));
const { chromium } = rootRequire("playwright");
const electronPath = clientRequire("electron");
const port = 3125;
const firebaseDatabasePort = 9000;
const electronDebugPort = 39213;
const screenshotDirectory = process.env.WORSHIPSYNC_E2E_SCREENSHOT_DIR;
const realPreviewVisualOnly = process.env.WORSHIPSYNC_E2E_REAL_PREVIEW === "1";
const captureViewportScreenshot = async (page, target, path, runtime) => {
  if (runtime !== "Chromium") return;
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  const viewport = page.viewportSize();
  assert.ok(box && viewport, `${runtime}: screenshot target is laid out`);
  const x = Math.max(0, box.x);
  const y = Math.max(0, box.y);
  const right = Math.min(viewport.width, box.x + box.width);
  const bottom = Math.min(viewport.height, box.y + box.height);
  assert.ok(right > x && bottom > y, `${runtime}: screenshot target intersects the viewport`);
  await page.screenshot({
    path,
    clip: { x, y, width: right - x, height: bottom - y },
    animations: "disabled",
  });
};
const waitForLayoutFrames = (page) => page.evaluate(
  () => new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))),
);
const assertVisibleDisplayCard = async (configuration, displayName, runtime) => {
  const nameField = configuration.getByLabel(`Name for ${displayName}`);
  assert.equal(await nameField.isVisible(), true, `${runtime}: ${displayName} name field is visible`);
  const card = nameField.locator("xpath=ancestor::li[1]");
  const bounds = await card.boundingBox();
  assert.ok(bounds && bounds.width > 0 && bounds.height > 0, `${runtime}: ${displayName} card has rendered dimensions`);
  assert.equal(await nameField.isEnabled(), true, `${runtime}: ${displayName} name setting is operable`);
};
const waitForVisibleDisplayText = async (page, stage, expectedText, runtime) => {
  const text = stage
    .locator(".display-box-text, .monitor-display-box-text")
    .filter({ hasText: expectedText })
    .first();
  await text.waitFor();
  const element = await text.elementHandle();
  await page.waitForFunction(
    (target) => {
      const style = window.getComputedStyle(target);
      const rect = target.getBoundingClientRect();
      return Number(style.opacity) > 0.95 &&
        style.visibility === "visible" &&
        rect.width > 0 &&
        rect.height > 0;
    },
    element,
    { timeout: 5000 },
  );
  assert.match(await stage.innerText(), new RegExp(expectedText), `${runtime}: preview text is painted`);
};
const virtualModules = new Map([
  ["\0multi-display-preview", `import React from "react"; export default function PresentationPreview(props){ const secondary = /^(Mirror source: |Staged for )/.test(props.name); const contextual = props.contextualQuickLinks?.map((action) => React.createElement("li", {"data-contextual-quick-link": action.id, key: action.id}, React.createElement("button", {type:"button", "aria-label":action.ariaLabel, title:action.tooltip, onClick:action.onClick}, action.label))); return React.createElement("section", {"data-testid": "preview-" + props.name, "data-info-name": props.info?.name ?? "", "data-live": String(!!props.isTransmitting), "data-video-position": props.info?.videoPlayback?.positionSeconds ?? "", "data-rendering-output-id": props.renderIdentity?.renderingOutputId ?? "", "data-render-mode": props.renderIdentity?.mode ?? "", style: secondary ? { width:"100%", aspectRatio:"16 / 9", overflow:"hidden", display:"grid", placeItems:"center" } : undefined}, React.createElement("strong", null, props.name), !props.minimalHeader && React.createElement("button", {type:"button", role:"switch", "aria-label":"Live", "aria-checked":!!props.isTransmitting, onClick:props.toggleIsTransmitting}, "Live"), contextual?.length ? React.createElement("ul", null, contextual) : null, props.footer); }`],
  ["\0multi-display-active-controller", `import React, { useContext } from "react"; import { useSelector } from "react-redux"; import { selectControllerProfiles } from "/src/store/controllerProfilesSlice.ts"; import { resolveControllerProfile, PRESENTATION_CONTROLLER_ID } from "/src/utils/controllerProfiles.ts"; const Context = React.createContext(PRESENTATION_CONTROLLER_ID); export const useActiveControllerId = () => useContext(Context); export const useHasActiveControllerContext = () => true; export const useActiveControllerProfile = () => { const id = useContext(Context); const profiles = useSelector(selectControllerProfiles); return resolveControllerProfile(profiles, id); }; export default Context;`],
  ["\0multi-display-board-alias", `export const useResolvedBoardDisplayAlias = () => "foyer";`],
  ["\0multi-display-board-preview", `export default function BoardMonitorPreview(){ return null; }`],
]);

const fixturePlugin = {
  name: "multi-display-controller-fixture",
  enforce: "pre",
  resolveId(source, importer) {
    const normalized = importer?.replaceAll("\\", "/") ?? "";
    if (source.endsWith("/context/activeController") || source === "../src/context/activeController" || source === "../../context/activeController") return "\0multi-display-active-controller";
    if (!realPreviewVisualOnly && normalized.includes("/containers/TransmitHandler/") && source.includes("components/Presentation/PresentationPreview")) return "\0multi-display-preview";
    if (!realPreviewVisualOnly && normalized.endsWith("/TransmitHandler.tsx") && source === "./BoardMonitorPreview") return "\0multi-display-board-preview";
    if (normalized.endsWith("/TransmitHandler.tsx") && source.includes("useResolvedBoardDisplayAlias")) return "\0multi-display-board-alias";
    return null;
  },
  load(id) {
    return virtualModules.get(id) ?? null;
  },
};

let server;
let buildDir;
let browser;
let desktop;
let electronProcess;
let databaseEmulatorProcess;
let desktopPage;
const stopChildProcessTree = async (child) => {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32" && child.pid) {
    try {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      // The process may have exited between the status check and taskkill.
    }
  }
  child.kill();
  await Promise.race([
    new Promise((resolveExit) => child.once("exit", resolveExit)),
    new Promise((resolveTimeout) => setTimeout(resolveTimeout, 5000)),
  ]);
};
try {
  buildDir = await mkdtemp(join(tmpdir(), "worshipsync-multi-display-"));
  if (screenshotDirectory) await mkdir(screenshotDirectory, { recursive: true });
  const firebaseCliCandidates = [
    process.env.FIREBASE_CLI_PATH,
    join(dirname(process.execPath), "node_modules", "firebase-tools", "lib", "bin", "firebase.js"),
  ].filter(Boolean);
  const firebaseCliPath = firebaseCliCandidates.find((candidate) => existsSync(candidate));
  assert.ok(
    firebaseCliPath,
    "Firebase CLI is required for the isolated Realtime Database emulator. Set FIREBASE_CLI_PATH to firebase-tools/lib/bin/firebase.js.",
  );
  const firebaseToolsRoot = resolve(dirname(firebaseCliPath), "..", "..");
  const emulatorMetadata = JSON.parse(
    await readFile(join(firebaseToolsRoot, "lib", "emulator", "downloadableEmulatorInfo.json"), "utf8"),
  );
  const emulatorCache = process.env.FIREBASE_EMULATORS_PATH ?? join(homedir(), ".cache", "firebase", "emulators");
  const databaseEmulatorJar = join(emulatorCache, emulatorMetadata.database.downloadPathRelativeToCacheDir);
  assert.ok(
    existsSync(databaseEmulatorJar),
    `Firebase Realtime Database emulator jar was not found at ${databaseEmulatorJar}. Start the Firebase CLI once to download it.`,
  );
  databaseEmulatorProcess = spawn(
    "java",
    [
      "-Duser.language=en",
      "-jar",
      databaseEmulatorJar,
      "--host",
      "127.0.0.1",
      "--port",
      String(firebaseDatabasePort),
    ],
    { cwd: buildDir, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  let emulatorLogs = "";
  databaseEmulatorProcess.stdout.setEncoding("utf8").on("data", (chunk) => { emulatorLogs += chunk; });
  databaseEmulatorProcess.stderr.setEncoding("utf8").on("data", (chunk) => { emulatorLogs += chunk; });
  const databaseEmulatorUrl = `http://127.0.0.1:${firebaseDatabasePort}/.json?ns=demo-worshipsync-multi-display-default-rtdb`;
  let databaseEmulatorReady = false;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (databaseEmulatorProcess.exitCode !== null) break;
    try {
      const response = await fetch(databaseEmulatorUrl);
      if (response.ok) {
        databaseEmulatorReady = true;
        break;
      }
    } catch {
      // Firebase is still starting its local database process.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  }
  assert.equal(
    databaseEmulatorReady,
    true,
    `Firebase Realtime Database emulator did not start: ${emulatorLogs}`,
  );
  await build({
    configFile: false,
    root: clientRoot,
    plugins: [fixturePlugin, react()],
    resolve: {
      dedupe: ["react", "react-dom", "react-redux"],
      alias: {
        "@": resolve(clientRoot, "src"),
        "@/utils": resolve(clientRoot, "src/utils"),
        "@/components": resolve(clientRoot, "src/components"),
        "@/containers": resolve(clientRoot, "src/containers"),
        "@/pages": resolve(clientRoot, "src/pages"),
        "@/context": resolve(clientRoot, "src/context"),
        "@/hooks": resolve(clientRoot, "src/hooks"),
      },
    },
    build: {
      outDir: buildDir,
      emptyOutDir: true,
      sourcemap: false,
      rollupOptions: { input: resolve(clientRoot, "e2e/multi-display-entry.html") },
    },
  });
  server = createHttpServer(async (request, response) => {
    const urlPath = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    const relativePath = urlPath === "/" ? "/e2e/multi-display-entry.html" : urlPath;
    const target = resolve(buildDir, `.${relativePath}`);
    if (target !== buildDir && !target.startsWith(`${buildDir}${sep}`)) {
      response.writeHead(403).end();
      return;
    }
    try {
      if (!(await stat(target)).isFile()) throw new Error("Not a file");
      const contentTypes = {
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".json": "application/json; charset=utf-8",
        ".svg": "image/svg+xml",
        ".woff2": "font/woff2",
      };
      response.writeHead(200, { "content-type": contentTypes[extname(target)] ?? "application/octet-stream" });
      createReadStream(target).pipe(response);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolveListen);
  });
  const url = `http://127.0.0.1:${port}/e2e/multi-display-entry.html?databasePort=${firebaseDatabasePort}`;

  const checkController = async (page, runtime) => {
    const errors = [];
    await page.route("**/api/churches/**/display-devices", (route) =>
      route.fulfill({ json: { success: true, displayDevices: [] } }),
    );
    if (realPreviewVisualOnly) {
      await page.addInitScript(() => {
        class FixtureEventSource {
          onmessage = null;
          onerror = null;
          close() {}
        }
        Object.defineProperty(window, "EventSource", { configurable: true, value: FixtureEventSource });
        Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, get: () => 5 });
      });
      await page.route("**/api/boards/foyer/display-items", (route) =>
        route.fulfill({ json: { aliasId: "foyer", items: [] } }),
      );
      await page.route("**/api/boards/foyer", (route) =>
        route.fulfill({
          json: {
            alias: {
              _id: "foyer",
              type: "alias",
              aliasId: "foyer",
              title: "Foyer Board",
              database: "fixture",
              currentBoardId: "board-1",
              history: [],
              presentationFontScale: 1,
              createdAt: 0,
              updatedAt: 0,
            },
            board: {
              _id: "board-1",
              type: "board",
              id: "board-1",
              aliasId: "foyer",
              database: "fixture",
              createdAt: 0,
              archived: false,
            },
          },
        }),
      );
    }
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text());
    });
    const runtimeUrl = new URL(url);
    runtimeUrl.searchParams.set("fixture", runtime.toLowerCase());
    const presentationOutputsPath = `churches/multi-display-${runtime.toLowerCase()}-fixture/data/presentation/outputs`;
    await page.goto(runtimeUrl.toString());
    try {
      await page.getByRole("heading", { name: "Multi-display fixture" }).waitFor({ timeout: 15000 });
    } catch (error) {
      const body = await page.locator("body").innerText().catch(() => "<unavailable>");
      throw new Error(`${runtime} fixture did not render. Body: ${body}. Browser errors: ${errors.join(" | ")}`, { cause: error });
    }
    await page.waitForFunction(() =>
      (window.__multiDisplayStore.getState().presentation.outputs.projector.info.name === "Sanctuary message" ||
        window.__multiDisplayStore.getState().presentation.outputs.projector.info.name === "Projector after source removal") &&
      window.__multiDisplayStore.getState().presentation.outputs.out_tv2.info.name === "TV2 staged message",
    );
    const waitForLive = (outputIds, expected) => page.waitForFunction(
      ({ ids, value }) => ids.every((id) => window.__multiDisplayStore.getState().presentation.outputs[id]?.isTransmitting === value),
      { ids: outputIds, value: expected },
      { timeout: 2000 },
    );
    const tv2 = page.getByTestId("preview-TV2");
    const tvs = page.getByTestId("preview-TVs");
    const monitorSurface = page.getByTestId("fixture-display-monitor");
    const projectorSurface = page.getByTestId("fixture-display-projector");
    const tvSurface = page.getByTestId("fixture-display-out_tvs");
    const tv2Surface = page.getByTestId("fixture-display-out_tv2");
    if (realPreviewVisualOnly) {
      await page.getByRole("button", { name: "Open display configuration" }).click();
      const configuration = page.getByTestId("display-configuration");
      const tvsRow = configuration.getByLabel("Name for TVs").locator("xpath=ancestor::li[1]");
      const tv2Row = configuration.getByLabel("Name for TV2").locator("xpath=ancestor::li[1]");
      await assertVisibleDisplayCard(configuration, "TVs", runtime);
      await assertVisibleDisplayCard(configuration, "TV2", runtime);
      for (const row of [tvsRow, tv2Row]) {
        await row.getByRole("combobox", { name: "Mirror source" }).click();
        await page.getByRole("option", { name: "Stage" }).click();
      }
      await page.waitForFunction(async (runtimeName) => {
        const settings = await window.__multiDisplayReadRemote(`churches/multi-display-${runtimeName}-fixture/data/displayMirrorSettings`);
        return settings?.out_tvs?.sourceIds?.[0] === "monitor" && settings.out_tvs.sourceIds.length === 1 &&
          settings?.out_tv2?.sourceIds?.[0] === "monitor" && settings.out_tv2.sourceIds.length === 1;
      }, runtime.toLowerCase());

      const outputRows = [tvsRow, tv2Row];
      const measureRows = async () => Promise.all(outputRows.map(async (row) => {
        const box = await row.boundingBox();
        assert.ok(box, `${runtime}: display card has a measured layout box`);
        return box;
      }));
      await page.setViewportSize({ width: 1280, height: 900 });
      const desktopRows = await measureRows();
      assert.ok(Math.abs(desktopRows[0].y - desktopRows[1].y) < 2 && desktopRows[1].x > desktopRows[0].x, `${runtime}: wide workspace places display cards in two columns`);
      await page.setViewportSize({ width: 768, height: 1024 });
      const tabletRows = await measureRows();
      assert.ok(Math.abs(tabletRows[0].x - tabletRows[1].x) < 2 && tabletRows[1].y > tabletRows[0].y, `${runtime}: narrower workspace stacks display cards in one column`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${runtime}: responsive display configuration has no horizontal overflow`);
      await page.setViewportSize({ width: 390, height: 844 });
      const phoneRows = await measureRows();
      assert.ok(Math.abs(phoneRows[0].x - phoneRows[1].x) < 2 && phoneRows[1].y > phoneRows[0].y, `${runtime}: phone workspace stacks display cards in one column`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${runtime}: phone display configuration has no horizontal overflow`);
      if (screenshotDirectory && runtime === "Chromium") {
        await configuration.screenshot({ path: join(screenshotDirectory, `${runtime.toLowerCase()}-display-cards-tablet.png`) });
      }
      await page.setViewportSize({ width: 1280, height: 900 });
      if (screenshotDirectory && runtime === "Chromium") {
        await configuration.screenshot({ path: join(screenshotDirectory, `${runtime.toLowerCase()}-display-cards-desktop.png`) });
      }

      await configuration.getByRole("button", { name: "Add display" }).click();
      await page.getByRole("button", { name: "Create new" }).click();
      await page.getByLabel("New display name").fill("Browser Added");
      await page.getByRole("button", { name: "Create display" }).click();
      await page.waitForFunction(() => {
        const output = window.__multiDisplayStore.getState().displayOutputs.list.find((candidate) => candidate.name === "Browser Added");
        return output && window.__multiDisplayStore.getState().controllerProfiles.list.find((profile) => profile.id === "controller_tvs")?.outputIds.includes(output.id);
      });
      await assertVisibleDisplayCard(configuration, "Browser Added", runtime);

      await configuration.getByRole("button", { name: "Add display" }).click();
      await page.getByRole("button", { name: "Use existing" }).click();
      await page.getByRole("combobox", { name: "Existing display" }).click();
      await page.getByRole("option", { name: /Sanctuary.*Projector/ }).click();
      await page.getByRole("button", { name: "Use existing" }).click();
      await page.waitForFunction(() => window.__multiDisplayStore.getState().controllerProfiles.list.find((profile) => profile.id === "controller_tvs")?.outputIds.includes("projector"));
      await assertVisibleDisplayCard(configuration, "Sanctuary", runtime);

      // A single card is capped even when the container can hold two columns.
      await page.evaluate(() => {
        window.__multiDisplayStore.dispatch({ type: "controllerProfiles/setControllerProfileOutputs", payload: { id: "controller_tvs", outputIds: ["out_tvs"] } });
      });
      await page.getByLabel("Name for TV2").waitFor({ state: "detached" });
      const singleCard = await configuration.getByLabel("Name for TVs").locator("xpath=ancestor::li[1]").boundingBox();
      assert.ok(singleCard && singleCard.width <= 673 && singleCard.width < desktopRows[1].x - desktopRows[0].x + desktopRows[0].width, `${runtime}: one display card stays capped instead of stretching across the workspace`);
      await page.evaluate(() => {
        window.__multiDisplayStore.dispatch({ type: "controllerProfiles/setControllerProfileOutputs", payload: { id: "controller_tvs", outputIds: ["out_tvs", "out_tv2"] } });
      });
      await page.getByLabel("Name for TV2").waitFor();

      await page.getByRole("button", { name: "Close display configuration" }).click();

      const destinationCard = page.locator('[data-measure="presentation-title"]').filter({ hasText: /^TVs$/ }).locator("xpath=ancestor::section[1]");
      const tv2Card = page.locator('[data-measure="presentation-title"]').filter({ hasText: /^TV2$/ }).locator("xpath=ancestor::section[1]");
      const openMirrorControls = async (outputId) => {
        const tile = page.locator(`[data-contextual-quick-link="mirroring-${outputId}"] button`);
        if (!(await tile.isVisible())) {
          const rail = page.getByTestId(`quick-link-rail-${outputId}`);
          await rail.getByRole("button", { name: /Show \d+ more Quick Links/ }).click();
        }
        await tile.click();
      };
      await openMirrorControls("out_tvs");
      await openMirrorControls("out_tv2");
      const projectorImageBackground = projectorSurface.locator(
        'img.display-box-background[src^="data:image/svg+xml"]',
      );
      const tvImageBackground = tvSurface.locator(
        'img.display-box-background[src^="data:image/svg+xml"]',
      );
      assert.equal(await projectorImageBackground.count(), 1, `${runtime}: the enabled source paints its image background`);
      assert.equal(await tvImageBackground.count(), 0, `${runtime}: a background-disabled destination hides its staged image`);
      const tvsMirrorProjector = destinationCard.getByRole("button", { name: "Mirror Sanctuary" });
      await tvsMirrorProjector.click();
      await page.waitForFunction(() =>
        window.__multiDisplayStore.getState().presentation.outputs.out_tvs?.followingOutputId === "projector",
      );
      await page.waitForFunction(() => {
        const stage = document.querySelector('[data-testid="fixture-display-out_tvs"]');
        return stage?.querySelector('img.display-box-background[src^="data:image/svg+xml"]') &&
          stage.querySelector('video[data-testid="hls-video-player"]');
      }, null, { timeout: 8000 });
      assert.equal(await tvImageBackground.count(), 1, `${runtime}: the mirrored output paints the source image background`);
      assert.equal(
        await tvSurface.getAttribute("data-render-source"),
        "projector",
        `${runtime}: the physical destination keeps its identity while rendering the source profile`,
      );
      const registryBeforeMirror = await page.evaluate(async (path) =>
        window.__multiDisplayReadRemote(path),
      `churches/multi-display-${runtime.toLowerCase()}-fixture/data/displayOutputs`);
      assert.equal(registryBeforeMirror.out_tvs.settings.showBackground, false, `${runtime}: mirroring does not persistently enable the destination background setting`);
      assert.equal(registryBeforeMirror.projector.settings.showBackground, true, `${runtime}: mirroring leaves the source background setting intact`);

      await page.evaluate(() => {
        window.__multiDisplayStore.dispatch({
          type: "displayOutputs/setDisplayOutputSettings",
          payload: { id: "projector", settings: { showBackground: false } },
        });
      });
      await tv2Card.getByRole("button", { name: "Mirror Sanctuary" }).click();
      await page.waitForFunction(() =>
        window.__multiDisplayStore.getState().presentation.outputs.out_tv2?.followingOutputId === "projector",
      );
      await page.waitForFunction(() => {
        const stage = document.querySelector('[data-testid="fixture-display-out_tv2"]');
        return !stage?.querySelector('img.display-box-background[src^="data:image/svg+xml"]') &&
          !stage?.querySelector('video[data-testid="hls-video-player"]');
      }, null, { timeout: 8000 });
      assert.equal(await tv2Surface.locator('img.display-box-background[src^="data:image/svg+xml"]').count(), 0, `${runtime}: a background-enabled destination adopts the source's disabled setting`);
      await tv2Card.getByRole("button", { name: "Stop mirroring" }).click();
      await page.waitForFunction(() =>
        window.__multiDisplayStore.getState().presentation.outputs.out_tv2?.followingOutputId === "",
      );
      await page.evaluate(() => {
        window.__multiDisplayStore.dispatch({
          type: "displayOutputs/setDisplayOutputSettings",
          payload: { id: "projector", settings: { showBackground: true } },
        });
      });
      await page.waitForFunction(() =>
        document.querySelector('[data-testid="fixture-display-out_tvs"]')
          ?.querySelector('img.display-box-background[src^="data:image/svg+xml"]'),
      );

      // A remote display can retain a held frame locally across a reconnect
      // even after the church registry says the relation is allowed again.
      // Reconcile an authoritative active relation carrying that old frame and
      // prove the already-mounted output adopts the source's live appearance.
      const remainingHeldBackground = await page.evaluate(() => {
        const state = window.__multiDisplayStore.getState();
        const source = state.presentation.outputs.projector;
        const staleSnapshot = {
          id: source.id,
          type: source.type,
          info: source.info,
          prevInfo: source.prevInfo,
          itemContentBlocked: source.itemContentBlocked,
          itemContentBlockedTime: source.itemContentBlockedTime,
          boardAliasId: source.boardAliasId,
          capturedAt: Date.now(),
          renderSettings: {
            showClock: false,
            showTimer: false,
            clockFontSize: 75,
            timerFontSize: 75,
            showNextSlide: false,
            showBackground: false,
            transitionDurationMs: 500,
          },
        };
        window.__multiDisplayStore.dispatch({
          type: "presentation/restoreOutputFollowing",
          payload: {
            outputId: "out_tvs",
            followingOutputId: "projector",
            followingOutputName: "Sanctuary",
            followingSnapshot: staleSnapshot,
          },
        });
        window.__multiDisplayStore.dispatch({
          type: "presentation/updateOutputsFromRemote",
          payload: {
            out_tvs: {
              type: "projector",
              followingOutputId: "projector",
              followingOutputName: "Sanctuary",
              followingSnapshot: staleSnapshot,
            },
          },
        });
        return window.__multiDisplayStore.getState().presentation.outputs.out_tvs
          ?.followingSnapshot?.renderSettings?.showBackground;
      });
      assert.equal(remainingHeldBackground, undefined, `${runtime}: allowed remote relation reconciliation clears the stale held setting synchronously`);
      await page.waitForFunction(() => {
        const slot = window.__multiDisplayStore.getState().presentation.outputs.out_tvs;
        const stage = document.querySelector('[data-testid="fixture-display-out_tvs"]');
        return !slot?.followingSnapshot &&
          stage?.querySelector('img.display-box-background[src^="data:image/svg+xml"]');
      }, null, { timeout: 3000 });
      assert.equal(await tvImageBackground.count(), 1, `${runtime}: an allowed remote relation clears a stale held appearance in the mounted output`);

      await page.evaluate(() => {
        window.__multiDisplayStore.dispatch({
          type: "displayOutputs/setDisplayOutputSettings",
          payload: { id: "projector", settings: { showBackground: false } },
        });
      });
      await page.waitForFunction(() => {
        const stage = document.querySelector('[data-testid="fixture-display-out_tvs"]');
        return !stage?.querySelector('img.display-box-background[src^="data:image/svg+xml"]') &&
          !stage?.querySelector('video[data-testid="hls-video-player"]');
      }, null, { timeout: 8000 });
      assert.equal(await tvImageBackground.count(), 0, `${runtime}: source changes hide the mirrored image background`);
      await page.evaluate(() => {
        window.__multiDisplayStore.dispatch({
          type: "displayOutputs/setDisplayOutputSettings",
          payload: { id: "projector", settings: { showBackground: true } },
        });
      });
      await page.waitForFunction(() => {
        const stage = document.querySelector('[data-testid="fixture-display-out_tvs"]');
        return stage?.querySelector('img.display-box-background[src^="data:image/svg+xml"]') &&
          stage.querySelector('video[data-testid="hls-video-player"]');
      }, null, { timeout: 10000 });
      assert.equal(await tvImageBackground.count(), 1, `${runtime}: source changes restore the mirrored image background`);
      await destinationCard.getByRole("button", { name: "Stop mirroring" }).click();
      await page.waitForFunction(() =>
        window.__multiDisplayStore.getState().presentation.outputs.out_tvs?.followingOutputId === "",
      );
      assert.equal(await tvImageBackground.count(), 0, `${runtime}: stopping mirroring restores the destination's hidden background`);
      assert.equal(await tvSurface.getAttribute("data-rendered-name"), "TVs staged message", `${runtime}: stopping mirroring restores independently staged content`);
      const mirrorAction = page.getByRole("button", { name: /^Mirror Stage/ });
      assert.equal(await mirrorAction.count(), 2, `${runtime}: both configured destinations have an independent mirror action`);
      const tv2MirrorAction = tv2Card.getByRole("button", { name: "Mirror Stage" });
      const tv2Expand = tv2Card.getByRole("button", { name: "Expand mirror display preview" });
      await tv2MirrorAction.click();
      await page.waitForFunction(() => window.__multiDisplayStore.getState().presentation.outputs.out_tv2?.followingOutputId === "monitor");
      assert.equal(await tv2Expand.getAttribute("aria-expanded"), "false", `${runtime}: starting a mirror keeps the other destination's preview collapsed`);
      assert.equal(await tv2Card.getByRole("heading", { name: "Mirror source: Stage", exact: true }).count(), 0, `${runtime}: collapsed mirroring destination does not mount a secondary source preview`);

      const collapsedAction = destinationCard.getByRole("button", { name: "Mirror Stage" });
      const collapsedExpand = destinationCard.getByRole("button", { name: "Expand mirror display preview" });
      assert.equal(await collapsedExpand.getAttribute("aria-expanded"), "false", `${runtime}: mirror previews start collapsed`);
      const collapsedHeight = (await destinationCard.boundingBox())?.height;
      assert.ok(collapsedHeight, `${runtime}: collapsed destination card has a measurable height`);
      await collapsedAction.click();
      await page.waitForFunction(() => window.__multiDisplayStore.getState().presentation.outputs.out_tvs?.followingOutputId === "monitor");
      assert.equal(await destinationCard.getByRole("button", { name: "Expand mirror display preview" }).getAttribute("aria-expanded"), "false", `${runtime}: starting mirroring does not expand the destination preview`);
      assert.equal(await destinationCard.getByTestId("mirror-secondary-preview-out_tvs").count(), 0, `${runtime}: collapsed mirroring reserves no secondary preview region`);
      const mirroredCollapsedHeight = (await destinationCard.boundingBox())?.height;
      assert.ok(mirroredCollapsedHeight && Math.abs(mirroredCollapsedHeight - collapsedHeight) < 2, `${runtime}: collapsed independent and mirroring card heights match`);
      await destinationCard.getByRole("button", { name: "Stop mirroring" }).click();
      await page.waitForFunction(() => window.__multiDisplayStore.getState().presentation.outputs.out_tvs?.followingOutputId === "");
      const stoppedCollapsedHeight = (await destinationCard.boundingBox())?.height;
      assert.ok(stoppedCollapsedHeight && Math.abs(stoppedCollapsedHeight - collapsedHeight) < 2, `${runtime}: stopping mirroring leaves collapsed card height unchanged`);

      await destinationCard.getByRole("button", { name: "Expand mirror display preview" }).click();
      // TV2 already follows this source while its own secondary preview is
      // collapsed. TVs must still render its source in its own expanded region.
      const sourceTitle = page.getByRole("heading", { name: "Mirror source: Stage", exact: true });
      await sourceTitle.waitFor();
      await collapsedAction.waitFor();
      const sourceCard = sourceTitle.locator("xpath=ancestor::section[1]");
      const sourceStage = sourceCard.locator("[data-testid='content-hidden-preview-stage'] .aspect-video").first();
      const nextSlide = sourceCard.getByTestId("monitor-next-slide-layout");
      await nextSlide.waitFor();
      await waitForVisibleDisplayText(page, sourceStage, "Stage message", runtime);
      await waitForVisibleDisplayText(page, nextSlide, "Next Stage message", runtime);
      assert.match(await sourceStage.innerText(), /Stage message/, `${runtime}: real mirror source preview shows its current content`);
      assert.match(await nextSlide.innerText(), /Next Stage message/, `${runtime}: monitor next-slide content remains visible in the source preview`);
      const sourceMetrics = async () => {
        const [stageBox, titleBox, nextSlideBox] = await Promise.all([
          sourceStage.boundingBox(),
          sourceTitle.boundingBox(),
          nextSlide.boundingBox(),
        ]);
        assert.ok(stageBox && titleBox && nextSlideBox, `${runtime}: monitor source preview is laid out`);
        assert.ok(Math.abs(stageBox.width / stageBox.height - 16 / 9) < 0.05, `${runtime}: monitor source stage stays 16:9`);
        assert.ok(Math.abs((stageBox.x + stageBox.width / 2) - (titleBox.x + titleBox.width / 2)) < 2, `${runtime}: monitor preview title is centered over its stage`);
        assert.ok(nextSlideBox.x >= stageBox.x - 1 && nextSlideBox.y >= stageBox.y - 1 && nextSlideBox.x + nextSlideBox.width <= stageBox.x + stageBox.width + 1 && nextSlideBox.y + nextSlideBox.height <= stageBox.y + stageBox.height + 1, `${runtime}: monitor next-slide layout remains inside the stage`);
      };
      if (screenshotDirectory) {
        await page.setViewportSize({ width: 1280, height: 900 });
        await captureViewportScreenshot(page, destinationCard, join(screenshotDirectory, `${runtime.toLowerCase()}-real-source-desktop.png`), runtime);
      }
      await sourceMetrics();
      await page.setViewportSize({ width: 768, height: 1024 });
      await destinationCard.scrollIntoViewIfNeeded();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${runtime}: real source preview fits the narrow controller width`);
      await sourceMetrics();
      if (screenshotDirectory) {
        await captureViewportScreenshot(page, destinationCard, join(screenshotDirectory, `${runtime.toLowerCase()}-real-source-narrow.png`), runtime);
      }

      await page.setViewportSize({ width: 1280, height: 900 });
      await waitForLayoutFrames(page);
      const expandedHeight = (await destinationCard.boundingBox())?.height;
      await collapsedAction.click();
      await page.waitForFunction(() => window.__multiDisplayStore.getState().presentation.outputs.out_tvs?.followingOutputId === "monitor");
      const stagedTitle = page.getByRole("heading", { name: "Staged for TVs", exact: true });
      await stagedTitle.waitFor();
      assert.equal(await stagedTitle.isVisible(), true, `${runtime}: destination stage appears while mirroring`);
      const stagedCard = page.getByTestId("staged-preview-out_tvs");
      const stagedSection = stagedTitle.locator("xpath=ancestor::section[1]");
      const stagedStage = stagedCard.locator("[data-testid='content-hidden-preview-stage'] .aspect-video").first();
      const stagedBox = await stagedStage.boundingBox();
      const stagedTitleBox = await stagedTitle.boundingBox();
      assert.ok(stagedBox && stagedTitleBox, `${runtime}: staged preview is laid out`);
      assert.ok(Math.abs(stagedBox.width / stagedBox.height - 16 / 9) < 0.05, `${runtime}: staged preview stays 16:9`);
      assert.ok(Math.abs((stagedBox.x + stagedBox.width / 2) - (stagedTitleBox.x + stagedTitleBox.width / 2)) < 2, `${runtime}: staged preview title is centered over its stage`);
      await waitForVisibleDisplayText(page, stagedStage, "TVs staged message", runtime);
      assert.match(await stagedStage.innerText(), /TVs staged message/, `${runtime}: real staged preview shows the destination's independent content`);
      await waitForLayoutFrames(page);
      const mirroredExpandedHeight = (await destinationCard.boundingBox())?.height;
      // Monitor and projector secondary previews have slightly different
      // rendered control chrome; both should remain within one compact row.
      assert.ok(expandedHeight && mirroredExpandedHeight && Math.abs(expandedHeight - mirroredExpandedHeight) <= 12, `${runtime}: expanded independent and mirroring cards stay within one compact control row (independent=${expandedHeight}, mirroring=${mirroredExpandedHeight})`);
      if (screenshotDirectory) {
        await captureViewportScreenshot(page, stagedSection, join(screenshotDirectory, `${runtime.toLowerCase()}-real-staged-desktop.png`), runtime);
      }
      await page.setViewportSize({ width: 768, height: 1024 });
      await stagedSection.scrollIntoViewIfNeeded();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${runtime}: staged preview fits the narrow controller width`);
      const narrowStagedBox = await stagedStage.boundingBox();
      assert.ok(narrowStagedBox && Math.abs(narrowStagedBox.width / narrowStagedBox.height - 16 / 9) < 0.05, `${runtime}: narrow staged preview stays 16:9`);
      if (screenshotDirectory) {
        await captureViewportScreenshot(page, stagedSection, join(screenshotDirectory, `${runtime.toLowerCase()}-real-staged-narrow.png`), runtime);
      }
      await page.setViewportSize({ width: 1280, height: 900 });
      await destinationCard.getByRole("button", { name: "Stop mirroring" }).click();
      await page.waitForFunction(() => window.__multiDisplayStore.getState().presentation.outputs.out_tvs?.followingOutputId === "");
      assert.equal(await sourceTitle.isVisible(), true, `${runtime}: source preview returns after Stop`);
      assert.equal(await stagedTitle.isVisible(), false, `${runtime}: staged preview hides after Stop`);

      // Compare shared-source renderer fan-out after a fresh mount. Each
      // destination may inspect the same source independently, but unopened
      // tiles should not create secondary renderers or media elements.
      const tv2ControllerCard = page.locator('[data-measure="presentation-title"]').filter({ hasText: /^TV2$/ }).locator("xpath=ancestor::section[1]");
      await tv2ControllerCard.getByRole("button", { name: "Stop mirroring" }).click();
      await page.waitForFunction(() => window.__multiDisplayStore.getState().presentation.outputs.out_tv2?.followingOutputId === "");
      await page.getByRole("button", { name: "Open display configuration" }).click();
      const sharedSourceConfiguration = page.getByTestId("display-configuration");
      for (const outputId of ["out_tvs", "out_tv2"]) {
        const row = sharedSourceConfiguration.getByLabel(`Name for ${outputId === "out_tvs" ? "TVs" : "TV2"}`).locator("xpath=ancestor::li[1]");
        await row.getByRole("combobox", { name: "Mirror source" }).click();
        await page.getByRole("option", { name: "Sanctuary" }).click();
      }
      await page.waitForFunction(async (runtimeName) => {
        const settings = await window.__multiDisplayReadRemote(`churches/multi-display-${runtimeName}-fixture/data/displayMirrorSettings`);
        return settings?.out_tvs?.sourceIds?.[0] === "projector" &&
          settings?.out_tv2?.sourceIds?.[0] === "projector";
      }, runtime.toLowerCase());
      await page.getByRole("button", { name: "Close display configuration" }).click();
      await page.reload();
      await page.getByRole("heading", { name: "Multi-display fixture" }).waitFor({ timeout: 15000 });
      const reopenedTvsCard = page.locator('[data-measure="presentation-title"]').filter({ hasText: /^TVs$/ }).locator("xpath=ancestor::section[1]");
      const reopenedTv2Card = page.locator('[data-measure="presentation-title"]').filter({ hasText: /^TV2$/ }).locator("xpath=ancestor::section[1]");
      await openMirrorControls("out_tvs");
      await openMirrorControls("out_tv2");
      assert.equal(await reopenedTvsCard.getByRole("button", { name: "Expand mirror display preview" }).getAttribute("aria-expanded"), "false", `${runtime}: TVs preview resets collapsed on page mount`);
      assert.equal(await reopenedTv2Card.getByRole("button", { name: "Expand mirror display preview" }).getAttribute("aria-expanded"), "false", `${runtime}: TV2 preview resets collapsed on page mount`);
      assert.equal(await page.getByTestId("mirror-preview-frame").count(), 0, `${runtime}: unopened destinations mount no secondary preview renderers`);
      assert.equal(await page.locator('[data-testid^="mirror-source-preview-"] video[data-testid="hls-video-player"]').count(), 0, `${runtime}: unopened destinations mount no source video players`);
      await reopenedTvsCard.getByRole("button", { name: "Expand mirror display preview" }).click();
      await reopenedTv2Card.getByRole("button", { name: "Expand mirror display preview" }).click();
      const tvsSourceVideo = page.getByTestId("mirror-source-preview-out_tvs").locator('video[data-testid="hls-video-player"]');
      const tv2SourceVideo = page.getByTestId("mirror-source-preview-out_tv2").locator('video[data-testid="hls-video-player"]');
      await tvsSourceVideo.waitFor();
      await tv2SourceVideo.waitFor();
      await page.waitForFunction(() => ["out_tvs", "out_tv2"].every((outputId) => {
        const video = document.querySelector(`[data-testid="mirror-source-preview-${outputId}"] video[data-testid="hls-video-player"]`);
        return video?.readyState >= 2 && !video.paused && video.currentTime > 0.25;
      }), null, { timeout: 10000 });
      assert.equal(await page.getByRole("heading", { name: "Mirror source: Sanctuary", exact: true }).count(), 2, `${runtime}: each expanded destination has its own inspectable source renderer`);
      assert.equal(await page.locator('[data-testid^="mirror-source-preview-"] video[data-testid="hls-video-player"]').count(), 2, `${runtime}: two expanded destinations create two source video elements`);
      assert.equal(await page.getByTestId("mirror-preview-frame").count(), 4, `${runtime}: two destinations each retain one source and one staged preview renderer`);
      await tvsSourceVideo.evaluate((video) => { window.__multiDisplayRetainedVideo = video; });
      const tvsPositionBeforeCollapse = await tvsSourceVideo.evaluate((video) => video.currentTime);
      await reopenedTvsCard.getByRole("button", { name: "Collapse mirror display preview" }).click();
      assert.equal(await tv2SourceVideo.isVisible(), true, `${runtime}: collapsing TVs leaves TV2's independent source preview visible`);
      await reopenedTvsCard.getByRole("button", { name: "Expand mirror display preview" }).click();
      const tvsVideoRetained = await tvsSourceVideo.evaluate((video) => video === window.__multiDisplayRetainedVideo);
      assert.equal(tvsVideoRetained, true, `${runtime}: collapse and reopen retain the same source video element`);
      const { position: tvsPositionAfterReopen, duration: tvsVideoDuration } = await tvsSourceVideo.evaluate((video) => ({
        position: video.currentTime,
        duration: video.duration,
      }));
      const videoLoopedDuringCollapse = Number.isFinite(tvsVideoDuration) &&
        tvsPositionBeforeCollapse >= tvsVideoDuration - 0.75 &&
        tvsPositionAfterReopen <= 1;
      assert.ok(tvsPositionAfterReopen >= tvsPositionBeforeCollapse - 1 || videoLoopedDuringCollapse, `${runtime}: collapse and reopen retain the source playhead within one second outside a natural video loop (before=${tvsPositionBeforeCollapse}, after=${tvsPositionAfterReopen}, duration=${tvsVideoDuration})`);

      // Verify the contextual controller controls against the real preview and
      // board preview renderers, including the narrow touch layout.
      await page.getByTestId("switch-controller").click();
      const monitorTitle = page.locator('[data-measure="presentation-title"]').filter({ hasText: /^Stage$/ });
      await monitorTitle.waitFor();
      const monitorCard = monitorTitle.locator("xpath=ancestor::section[1]");
      const controllerMain = page.locator("main").first();
      const boardTileSelector = '[data-contextual-quick-link="discussion-board-monitor"] button';
      const mirrorTileSelector = '[data-contextual-quick-link="mirroring-monitor"] button';
      const getContextualAction = async (selector) => {
        const tile = page.locator(selector);
        if (!(await tile.isVisible())) {
          const rail = page.getByTestId("quick-link-rail-monitor");
          await rail.getByRole("button", { name: /Show \d+ more Quick Links/ }).click();
        }
        await tile.waitFor({ state: "visible" });
        return tile;
      };
      const captureController = async (filename, target = controllerMain) => {
        if (screenshotDirectory) {
          await captureViewportScreenshot(page, target, join(screenshotDirectory, `${runtime.toLowerCase()}-${filename}.png`), runtime);
        }
      };
      const getBoardControls = () => page.getByTestId("discussion-board-controls");
      const getBoardAction = () => getContextualAction(boardTileSelector);
      const getMirrorAction = () => getContextualAction(mirrorTileSelector);

      await page.setViewportSize({ width: 1280, height: 900 });
      await page.evaluate(() => window.scrollTo(0, 0));
      const previewColumn = monitorCard.locator('[data-measure="presentation-preview-column"]');
      await page.evaluate(() => window.__multiDisplaySeedQuickLinks());
      await page.waitForFunction(() => window.__multiDisplayStore.getState().undoable.present.preferences.quickLinks.length === 2);
      await previewColumn.evaluate((element) => { element.style.height = "210px"; });
      await waitForLayoutFrames(page);
      const railMeasurement = await page.getByTestId("quick-link-rail-monitor").evaluate((rail) => ({
        columnHeight: rail.previousElementSibling.getBoundingClientRect().height,
        railHeight: rail.getBoundingClientRect().height,
        tileHeights: Array.from(rail.querySelectorAll('li[data-quick-link-tile="true"]')).map((tile) => tile.getBoundingClientRect().height),
        overflowHeight: rail.querySelector('button[aria-label^="Show "]')?.getBoundingClientRect().height ?? null,
      }));
      console.log(`${runtime}: compact rail rendered measurement ${JSON.stringify(railMeasurement)}`);
      assert.equal(await monitorCard.locator('li[data-quick-link-tile="true"]:not([data-contextual-quick-link])').count(), 2, `${runtime}: both saved Quick Links render on the real monitor rail`);
      await page.locator(boardTileSelector).waitFor({ state: "visible" });
      await page.locator(mirrorTileSelector).waitFor({ state: "visible" });
      assert.equal(await page.locator(boardTileSelector).isVisible(), true, `${runtime}: compact Discussion Board shortcut fits directly in the desktop rail`);
      assert.equal(await page.locator(mirrorTileSelector).isVisible(), true, `${runtime}: compact Mirroring shortcut fits directly in the desktop rail`);
      for (const selector of [boardTileSelector, mirrorTileSelector]) {
        const box = await page.locator(selector).boundingBox();
        assert.ok(box && Math.abs(box.height - 32) <= 1, `${runtime}: desktop contextual Quick Link has a measured 32px height`);
      }
      await previewColumn.evaluate((element) => { element.style.height = ""; });
      await waitForLayoutFrames(page);
      await getBoardAction();
      await getMirrorAction();
      assert.equal(await getBoardControls().count(), 0, `${runtime}: Discussion Board controls are absent by default`);
      const mirrorButtonWhileHidden = monitorCard.locator('button[aria-label="Mirror Sanctuary"]');
      assert.equal(await mirrorButtonWhileHidden.isVisible(), false, `${runtime}: mirroring controls are hidden by default`);
      await captureController("contextual-both-hidden-desktop");

      // Force a short measured rail to place Board in the standard overflow
      // popover, then activate it there before restoring the real preview size.
      await previewColumn.evaluate((element) => { element.style.height = "52px"; });
      await waitForLayoutFrames(page);
      const overflowButton = page.getByTestId("quick-link-rail-monitor").getByRole("button", { name: /Show \d+ more Quick Links/ });
      await overflowButton.waitFor({ state: "visible" });
      assert.equal(await page.locator(boardTileSelector).isVisible(), false, `${runtime}: constrained rail moves Discussion Board into Quick Links overflow`);
      await overflowButton.click();
      await page.locator(boardTileSelector).waitFor({ state: "visible" });
      assert.equal(await page.locator(boardTileSelector).getAttribute("title"), "Discussion Board", `${runtime}: overflow Board shortcut keeps its tooltip`);
      await page.locator(boardTileSelector).click();
      await getBoardControls().waitFor();
      await page.waitForTimeout(250);
      const boardTransitionDuration = await getBoardControls().evaluate((element) =>
        getComputedStyle(element.parentElement.parentElement).transitionDuration,
      );
      assert.match(boardTransitionDuration, /0\.2s/, `${runtime}: Discussion Board panel expands with a 200ms height transition`);
      await previewColumn.evaluate((element) => { element.style.height = ""; });
      await waitForLayoutFrames(page);

      const boardHeader = getBoardControls().getByTestId("discussion-board-header");
      await getBoardControls().scrollIntoViewIfNeeded();
      const legacyHeaderStyle = await page.addStyleTag({
        content: '[data-testid="discussion-board-header"] { height: auto !important; min-height: 0 !important; padding-top: .25rem !important; padding-bottom: .25rem !important; }',
      });
      const legacyHeaderBox = await boardHeader.boundingBox();
      const boardControlsBox = await getBoardControls().boundingBox();
      assert.ok(legacyHeaderBox && boardControlsBox && legacyHeaderBox.height < 30, `${runtime}: legacy Discussion Board header rendered shorter than 30px`);
      assert.ok(legacyHeaderBox.width >= boardControlsBox.width - 3, `${runtime}: Discussion Board header spans the full panel content width`);
      await captureController("discussion-board-header-before-sizing-desktop", getBoardControls());
      await legacyHeaderStyle.evaluate((style) => style.remove());
      const desktopHeaderBox = await boardHeader.boundingBox();
      assert.ok(desktopHeaderBox && Math.abs(desktopHeaderBox.height - 32) <= 1, `${runtime}: desktop Discussion Board header is 32px high`);
      assert.ok(desktopHeaderBox.width >= boardControlsBox.width - 3, `${runtime}: desktop header keeps a full-width click target`);
      await captureController("discussion-board-header-after-sizing-desktop", getBoardControls());

      // Click both ends of the header and use the keyboard to prove the entire
      // measured bar, chevron included, is the disclosure button.
      let headerBox = await boardHeader.boundingBox();
      assert.ok(headerBox, `${runtime}: Discussion Board header has a measurable hit area`);
      await page.mouse.click(headerBox.x + 2, headerBox.y + headerBox.height / 2);
      await page.waitForFunction(() => document.querySelector('[data-testid="discussion-board-header"]')?.getAttribute("aria-expanded") === "false");
      headerBox = await boardHeader.boundingBox();
      assert.ok(headerBox, `${runtime}: Discussion Board header remains laid out while collapsed`);
      await page.mouse.click(headerBox.x + headerBox.width - 2, headerBox.y + headerBox.height / 2);
      await page.waitForFunction(() => document.querySelector('[data-testid="discussion-board-header"]')?.getAttribute("aria-expanded") === "true");
      await boardHeader.focus();
      await boardHeader.press("Space");
      await page.waitForFunction(() => document.querySelector('[data-testid="discussion-board-header"]')?.getAttribute("aria-expanded") === "false");

      await (await getBoardAction()).click();
      await getBoardControls().waitFor({ state: "detached" });
      await (await getMirrorAction()).click();
      const mirrorButton = monitorCard.getByRole("button", { name: "Mirror Sanctuary" });
      const mirrorExpand = monitorCard.getByRole("button", { name: "Expand mirror display preview" });
      const mirrorControlsPanel = monitorCard.getByTestId("mirror-controls-panel-monitor");
      await mirrorButton.waitFor({ state: "visible" });
      await page.waitForTimeout(250);
      const mirrorTransitionDuration = await mirrorControlsPanel.evaluate((element) =>
        getComputedStyle(element.parentElement.parentElement).transitionDuration,
      );
      assert.match(mirrorTransitionDuration, /0\.2s/, `${runtime}: mirror controls expand with a 200ms height transition`);
      const desktopMirrorBox = await mirrorButton.boundingBox();
      const desktopExpandBox = await mirrorExpand.boundingBox();
      assert.ok(desktopMirrorBox && desktopExpandBox, `${runtime}: desktop mirroring controls have measured hit areas`);
      assert.ok(Math.abs(desktopMirrorBox.height - 32) <= 1, `${runtime}: desktop Mirror button is 32px high`);
      assert.ok(Math.abs(desktopExpandBox.height - desktopMirrorBox.height) <= 1, `${runtime}: desktop mirror preview expansion button matches the primary control height`);
      await captureController("mirror-controls-expanded-only-desktop", monitorCard);

      await (await getBoardAction()).click();
      await getBoardControls().waitFor();
      await page.waitForTimeout(250);
      await captureController("contextual-both-expanded-desktop");
      await (await getBoardAction()).click();
      await getBoardControls().waitFor({ state: "detached" });
      await (await getMirrorAction()).click();
      await mirrorButton.waitFor({ state: "hidden" });
      await captureController("contextual-both-hidden-desktop-final");

      // Board output stays live when its control panel is hidden, and its green
      // active state and compact display-header indicator remain visible.
      await (await getBoardAction()).click();
      await page.waitForTimeout(250);
      const onStage = getBoardControls().getByRole("switch", { name: "On Stage" });
      await onStage.waitFor();
      assert.equal(await onStage.getAttribute("aria-checked"), "false", `${runtime}: board output starts off`);
      await onStage.click();
      await page.waitForFunction(() => window.__multiDisplayStore.getState().presentation.outputs.monitor?.boardAliasId === "foyer");
      await (await getBoardAction()).click();
      await getBoardControls().waitFor({ state: "detached" });
      assert.equal(await page.evaluate(() => window.__multiDisplayStore.getState().presentation.outputs.monitor?.boardAliasId), "foyer", `${runtime}: hiding Board controls preserves the live board output`);
      assert.equal(await monitorCard.getByRole("img", { name: "Discussion Board displayed on Stage" }).count(), 1, `${runtime}: active board indicator remains in the display header`);
      await page.locator('[data-contextual-quick-link="discussion-board-monitor"]').waitFor();
      assert.match(await page.locator('[data-contextual-quick-link="discussion-board-monitor"]').innerHTML(), /border-green-500/, `${runtime}: active Board Quick Link uses green active styling`);
      await captureController("board-active-controls-hidden-desktop", monitorCard);

      // Hiding or showing Board controls does not change the independent mirror
      // controls or its active state.
      await (await getMirrorAction()).click();
      await mirrorButton.click();
      await page.waitForFunction(() => window.__multiDisplayStore.getState().presentation.outputs.monitor?.followingOutputId === "projector");
      await (await getMirrorAction()).click();
      await mirrorButton.waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => window.__multiDisplayStore.getState().presentation.outputs.monitor?.followingOutputId), "projector", `${runtime}: hiding mirroring controls preserves the active mirror relation`);
      assert.equal(await monitorCard.getByRole("img", { name: "Mirroring Sanctuary" }).count(), 1, `${runtime}: active mirroring indicator remains in the display header`);
      await captureController("mirroring-active-controls-hidden-desktop", monitorCard);

      await page.setViewportSize({ width: 768, height: 1024 });
      await waitForLayoutFrames(page);
      await page.evaluate(() => window.scrollTo(0, 0));
      for (const selector of [boardTileSelector, mirrorTileSelector]) {
        const quickLink = page.locator(selector);
        const box = await quickLink.boundingBox();
        const dimensions = await quickLink.evaluate((element) => ({
          className: element.className,
          computedHeight: getComputedStyle(element).height,
          computedMinHeight: getComputedStyle(element).minHeight,
          transform: getComputedStyle(element).transform,
        }));
        assert.ok(box && box.height >= 44, `${runtime}: tablet contextual Quick Link preserves a 44px touch target (height=${box?.height}, ${JSON.stringify(dimensions)})`);
      }
      await captureController("contextual-both-hidden-tablet");
      await (await getMirrorAction()).click();
      const tabletMirrorBox = await monitorCard.getByRole("button", { name: "Stop mirroring" }).boundingBox();
      const tabletExpandBox = await monitorCard.getByRole("button", { name: "Expand mirror display preview" }).boundingBox();
      assert.ok(tabletMirrorBox && tabletExpandBox, `${runtime}: tablet mirroring controls have measured hit areas`);
      assert.ok(tabletMirrorBox.height >= 44 && Math.abs(tabletExpandBox.height - tabletMirrorBox.height) <= 1, `${runtime}: tablet mirroring buttons preserve matching 44px touch targets (mirror=${tabletMirrorBox.height}, preview=${tabletExpandBox.height}, classes=${await monitorCard.getByRole("button", { name: "Stop mirroring" }).getAttribute("class")})`);
      await captureController("mirror-controls-expanded-only-tablet", monitorCard);
      await (await getBoardAction()).click();
      const tabletHeaderBox = await getBoardControls().getByTestId("discussion-board-header").boundingBox();
      assert.ok(tabletHeaderBox && tabletHeaderBox.height >= 44, `${runtime}: tablet Discussion Board header preserves a 44px touch target`);
      await captureController("discussion-board-header-after-sizing-tablet", getBoardControls());
      await captureController("contextual-both-expanded-tablet");
      await (await getBoardAction()).click();
      await (await getMirrorAction()).click();
      await captureController("contextual-both-hidden-tablet-final");

      // The auxiliary controller cannot expose board controls because it does
      // not own the board-capable monitor/projector outputs.
      await page.getByTestId("switch-controller").click();
      await page.getByTestId("quick-link-rail-out_tvs").waitFor();
      assert.equal(await page.getByRole("button", { name: "Discussion Board", exact: true }).count(), 0, `${runtime}: auxiliary controller does not receive the Discussion Board shortcut`);
      await page.setViewportSize({ width: 1280, height: 900 });
      assert.deepEqual(errors, [], `${runtime}: no browser runtime errors during real preview layout`);
      return;
    }
    const tvsMirrorQuickLink = page.locator('[data-contextual-quick-link="mirroring-out_tvs"] button');
    if (!(await tvsMirrorQuickLink.isVisible())) {
      await page.getByTestId("quick-link-rail-out_tvs")
        .getByRole("button", { name: /Show \d+ more Quick Links/ })
        .click();
    }
    await tvsMirrorQuickLink.click();
    await tvs.getByRole("button", { name: "Expand mirror display preview" }).waitFor({ state: "visible" });
    await tvs.getByRole("button", { name: "Expand mirror display preview" }).click();
    const sourcePreview = tvs.getByTestId("preview-Mirror source: Sanctuary");
    await sourcePreview.waitFor();
    if (screenshotDirectory) {
      await page.setViewportSize({ width: 1280, height: 900 });
      await captureViewportScreenshot(page, tvs, join(screenshotDirectory, `${runtime.toLowerCase()}-mirror-source-preview-desktop.png`), runtime);
      await page.setViewportSize({ width: 768, height: 1024 });
      await captureViewportScreenshot(page, tvs, join(screenshotDirectory, `${runtime.toLowerCase()}-mirror-source-preview-narrow.png`), runtime);
      await page.setViewportSize({ width: 1280, height: 900 });
    }
    const sourceFrame = tvs.getByTestId("mirror-preview-frame").first();
    const [sourceBox, sourceFrameBox] = await Promise.all([
      sourcePreview.boundingBox(),
      sourceFrame.boundingBox(),
    ]);
    assert.ok(sourceBox && sourceFrameBox, `${runtime}: configured source preview is laid out`);
    assert.ok(Math.abs(sourceBox.width / sourceBox.height - 16 / 9) < 0.05, `${runtime}: source preview keeps a 16:9 stage`);
    assert.ok(Math.abs((sourceBox.x + sourceBox.width / 2) - (sourceFrameBox.x + sourceFrameBox.width / 2)) < 1, `${runtime}: source preview is horizontally centered`);
    const initialRemote = await page.evaluate((path) => window.__multiDisplayReadRemote(path), presentationOutputsPath);
    assert.equal(
      initialRemote?.out_tv2?.info?.name,
      "TV2 staged message",
      `${runtime}: isolated emulator fixture contains its starting stage; remote=${JSON.stringify(initialRemote)}`,
    );
    assert.equal(await page.getByTestId("preview-Sanctuary").count(), 0, `${runtime}: another controller's source is not a controllable tile`);
    assert.equal(await monitorSurface.getAttribute("data-render-profile"), "monitor", `${runtime}: the stage display starts with its own render profile`);
    assert.equal(await monitorSurface.getAttribute("data-rendered-name"), "Stage message", `${runtime}: the stage display starts with its own content`);
    await monitorSurface.getByTestId("monitor-next-slide-layout").waitFor();
    await page.waitForFunction(() => {
      const video = document.querySelector('[data-testid="fixture-display-projector"] video[data-testid="hls-video-player"]');
      return video?.readyState >= 2 && !video.paused && video.currentTime > 0.25;
    }, null, { timeout: 10000 });

    await page.getByRole("button", { name: "Open display configuration" }).click();
    const initialDisplayConfiguration = page.getByTestId("display-configuration");
    const tvsConfigurationRow = initialDisplayConfiguration.getByLabel("Name for TVs").locator("xpath=ancestor::li[1]");
    const tvsSourceSelector = tvsConfigurationRow.getByRole("combobox", { name: "Mirror source" });
    await tvsSourceSelector.click();
    await page.getByRole("option", { name: "Stage" }).click();
    await page.waitForFunction(async (runtimeName) => {
      const settings = await window.__multiDisplayReadRemote(`churches/multi-display-${runtimeName}-fixture/data/displayMirrorSettings`);
      return settings?.out_tvs?.sourceIds?.length === 1 && settings.out_tvs.sourceIds[0] === "monitor";
    }, runtime.toLowerCase());
    await page.getByRole("button", { name: "Close display configuration" }).click();
    assert.equal(await tvs.getByRole("button", { name: "Mirror Stage" }).count(), 1, `${runtime}: the saved source appears as one Mirror action`);
    assert.equal(await tvs.getByTestId("preview-Mirror source: Stage").count(), 1, `${runtime}: the read-only source preview uses the configured display name`);
    await tvs.getByRole("button", { name: "Mirror Stage" }).click();
    await page.waitForFunction(() =>
      window.__multiDisplayStore.getState().presentation.outputs.out_tvs?.followingOutputId === "monitor",
    );
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="fixture-display-out_tvs"]')?.getAttribute("data-render-profile") === "monitor" &&
      document.querySelector('[data-testid="fixture-display-out_tvs"]')?.getAttribute("data-rendered-name") === "Stage message",
    );
    await tvSurface.getByTestId("monitor-next-slide-layout").waitFor();
    assert.match(await tvSurface.innerText(), /Next Stage message/, `${runtime}: projector destination renders the monitor source's next-slide content`);
    await tvs.getByRole("button", { name: "Stop mirroring" }).click();
    await page.waitForFunction(() =>
      window.__multiDisplayStore.getState().presentation.outputs.out_tvs?.followingOutputId === "",
    );
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="fixture-display-out_tvs"]')?.getAttribute("data-render-profile") === "projector",
    );
    assert.equal(await tvSurface.getAttribute("data-rendered-name"), "TVs staged message", `${runtime}: stopping restores the projector destination content`);

    const secondLive = tv2.getByRole("switch", { name: "Live" });
    assert.equal(await secondLive.getAttribute("aria-checked"), "false", `${runtime}: TV2 starts independently off`);
    await secondLive.click();
    await waitForLive(["out_tv2"], true);
    assert.equal(await secondLive.getAttribute("aria-checked"), "true", `${runtime}: the second same-type output toggles live`);

    const allLive = page.getByRole("switch", { name: /Live on All/ });
    await secondLive.click();
    await waitForLive(["out_tv2"], false);
    assert.equal(await allLive.getAttribute("aria-checked"), "false", `${runtime}: mixed state reports aggregate off`);
    await allLive.click();
    await waitForLive(["out_tvs", "out_tv2"], true);
    assert.equal(await tvs.getByRole("switch", { name: "Live" }).getAttribute("aria-checked"), "true", `${runtime}: mixed Live on All enables TVs`);
    assert.equal(await secondLive.getAttribute("aria-checked"), "true", `${runtime}: mixed Live on All enables TV2`);
    await allLive.click();
    await waitForLive(["out_tvs", "out_tv2"], false);
    assert.equal(await tvs.getByRole("switch", { name: "Live" }).getAttribute("aria-checked"), "false", `${runtime}: all-on Live on All turns TVs off`);
    assert.equal(await secondLive.getAttribute("aria-checked"), "false", `${runtime}: all-on Live on All turns TV2 off`);

    const beforeMirrorState = await page.evaluate((path) => window.__multiDisplayReadRemote(path), presentationOutputsPath);
    assert.equal(
      beforeMirrorState?.out_tv2?.info?.name,
      "TV2 staged message",
      `${runtime}: Live toggles preserve the staged remote content; remote=${JSON.stringify(beforeMirrorState)}`,
    );
    await page.locator('[data-contextual-quick-link="mirroring-out_tv2"] button').click();
    await tv2.getByRole("button", { name: "Mirror Sanctuary" }).waitFor({ state: "visible" });
    await tv2.getByRole("button", { name: "Mirror Sanctuary" }).click();
    try {
      await page.waitForFunction(
        () => window.__multiDisplayStore.getState().presentation.outputs.out_tv2?.followingOutputId === "projector",
        null,
        { timeout: 2000 },
      );
    } catch (error) {
      const local = await page.evaluate(() => window.__multiDisplayDebug());
      throw new Error(`${runtime}: local Redux did not retain the selected mirror; state=${JSON.stringify(local)}; browserErrors=${errors.join(" | ")}`, { cause: error });
    }
    await page.waitForFunction(async (path) => {
      const outputs = await window.__multiDisplayReadRemote(path);
      return outputs?.out_tv2?.followingOutputId === "projector";
    }, presentationOutputsPath, { timeout: 2000 });
    await page.waitForFunction(
      () => !window.__multiDisplayStore.getState().presentation.pendingMirrorChanges.out_tv2,
      null,
      { timeout: 5000 },
    );
    assert.equal(
      await tv2.getAttribute("data-info-name"),
      "Sanctuary message",
      `${runtime}: mirror renders the configured source; local=${JSON.stringify(await page.evaluate(() => window.__multiDisplayStore.getState().presentation.outputs))}`,
    );
    const tv2ExpandPreview = tv2.getByRole("button", { name: "Expand mirror display preview" });
    assert.equal(await tv2ExpandPreview.getAttribute("aria-expanded"), "false", `${runtime}: mirroring leaves TV2's secondary preview collapsed`);
    assert.equal(await page.getByTestId("preview-Staged for TV2").count(), 0, `${runtime}: collapsed mirroring does not mount a secondary preview`);
    await tv2ExpandPreview.click();
    assert.equal(await page.getByTestId("preview-Staged for TV2").getAttribute("data-info-name"), "TV2 staged message", `${runtime}: destination staging stays independent`);
    const mirroredState = await page.evaluate((path) => window.__multiDisplayReadRemote(path), presentationOutputsPath);
    assert.equal(
      (mirroredState?.out_tv2?.stagedInfo ?? mirroredState?.out_tv2?.info)?.name ?? null,
      "TV2 staged message",
      `${runtime}: Firebase retains the destination stage while mirroring; remote=${JSON.stringify(mirroredState)}`,
    );
    const stagedTv2 = page.getByTestId("preview-Staged for TV2");
    assert.equal(await stagedTv2.isVisible(), true, `${runtime}: staged preview appears while mirroring`);
    assert.equal(await stagedTv2.getAttribute("data-rendering-output-id"), "out_tv2", `${runtime}: staged preview keeps destination rendering identity`);
    await page.getByRole("button", { name: "Open display configuration" }).click();
    const tv2ConfigurationRow = page.getByTestId("display-configuration").getByLabel("Name for TV2").locator("xpath=ancestor::li[1]");
    const tv2SourceSelector = tv2ConfigurationRow.getByRole("combobox", { name: "Mirror source" });
    await tv2SourceSelector.click();
    await page.getByRole("option", { name: "TVs" }).click();
    assert.equal(
      await page.evaluate(() => window.__multiDisplayStore.getState().presentation.outputs.out_tv2?.followingOutputId),
      "projector",
      `${runtime}: changing the configured source does not switch an active relationship`,
    );
    await page.waitForFunction(async (runtimeName) => {
      const settings = await window.__multiDisplayReadRemote(`churches/multi-display-${runtimeName}-fixture/data/displayMirrorSettings`);
      return settings?.out_tv2?.sourceIds?.length === 1 && settings.out_tv2.sourceIds[0] === "out_tvs";
    }, runtime.toLowerCase());
    await page.getByRole("button", { name: "Close display configuration" }).click();
    await tv2.getByRole("button", { name: "Stop mirroring" }).click();
    await page.waitForFunction(() => window.__multiDisplayStore.getState().presentation.outputs.out_tv2?.followingOutputId === "");
    assert.equal(await tv2.getAttribute("data-info-name"), "TV2 staged message", `${runtime}: Stop restores the destination stage`);
    await tv2.getByRole("button", { name: "Mirror TVs" }).click();
    await page.waitForFunction(async (path) => {
      const outputs = await window.__multiDisplayReadRemote(path);
      return outputs?.out_tv2?.followingOutputId === "out_tvs";
    }, presentationOutputsPath, { timeout: 2000 });
    await page.waitForFunction(
      () => !window.__multiDisplayStore.getState().presentation.pendingMirrorChanges.out_tv2,
      null,
      { timeout: 5000 },
    );
    try {
      await page.waitForFunction(
        () => document.querySelector('[data-testid="preview-TV2"]')?.getAttribute("data-info-name") === "TVs staged message",
        null,
        { timeout: 3000 },
      );
    } catch (error) {
      throw new Error(`${runtime}: TV2 did not render the switched source; state=${JSON.stringify(await page.evaluate(() => window.__multiDisplayDebug()))}; browserErrors=${errors.join(" | ")}`, { cause: error });
    }
    assert.equal(
      await tv2.getAttribute("data-info-name"),
      "TVs staged message",
      `${runtime}: TV2 starts its newly configured source; state=${JSON.stringify(await page.evaluate(() => window.__multiDisplayDebug()))}`,
    );
    await tv2.getByRole("button", { name: "Stop mirroring" }).click();
    await page.waitForFunction(() => window.__multiDisplayStore.getState().presentation.outputs.out_tv2?.followingOutputId === "");
    await page.waitForFunction(async (path) => {
      const outputs = await window.__multiDisplayReadRemote(path);
      return outputs?.out_tv2?.followingOutputId === "";
    }, presentationOutputsPath, { timeout: 2000 });
    assert.equal(await tv2.getAttribute("data-info-name"), "TV2 staged message", `${runtime}: Stop restores the destination stage`);

    await page.getByTestId("switch-controller").click();
    await page.getByTestId("preview-Sanctuary").waitFor();
    await page.getByTestId("switch-controller").click();
    await tv2.waitFor();
    assert.equal(await tv2.getAttribute("data-info-name"), "TV2 staged message", `${runtime}: switching controllers retains output content`);

    await page.getByRole("button", { name: "Clear All" }).click();
    assert.equal(await page.evaluate(() => window.__multiDisplayStore.getState().presentation.outputs.projector.info.name), "Sanctuary message", `${runtime}: controller Clear All leaves the sanctuary output intact`);
    assert.equal(await page.evaluate(() => window.__multiDisplayStore.getState().presentation.outputs.out_tvs.info.name), "", `${runtime}: Clear All clears assigned TVs`);
    assert.equal(await page.evaluate(() => window.__multiDisplayStore.getState().presentation.outputs.out_tv2.info.name), "", `${runtime}: Clear All clears assigned TV2`);

    await page.getByTestId("switch-controller").click();
    const stagePreview = page.getByTestId("preview-Stage");
    await stagePreview.waitFor();
    await page.locator('[data-contextual-quick-link="mirroring-monitor"] button').click();
    await stagePreview.getByRole("button", { name: "Mirror Sanctuary" }).waitFor({ state: "visible" });
    await stagePreview.getByRole("button", { name: "Mirror Sanctuary" }).click();
    await page.waitForFunction(() =>
      window.__multiDisplayStore.getState().presentation.outputs.monitor?.followingOutputId === "projector",
    );
    await page.waitForFunction(async (path) => {
      const outputs = await window.__multiDisplayReadRemote(path);
      return outputs?.monitor?.followingOutputId === "projector";
    }, presentationOutputsPath, { timeout: 3000 });
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="fixture-display-monitor"]')?.getAttribute("data-render-profile") === "projector" &&
      document.querySelector('[data-testid="fixture-display-monitor"]')?.getAttribute("data-rendered-name") === "Sanctuary message",
    );
    await page.waitForFunction(() => {
      const source = document.querySelector('[data-testid="fixture-display-projector"] video[data-testid="hls-video-player"]');
      const mirror = document.querySelector('[data-testid="fixture-display-monitor"] video[data-testid="hls-video-player"]');
      return Boolean(
        source && mirror &&
        source.readyState >= 2 && mirror.readyState >= 2 &&
        !source.paused && !mirror.paused &&
        Math.abs(source.currentTime - mirror.currentTime) < 1,
      );
    }, null, { timeout: 10000 });
    const videoPositions = await Promise.all([
      projectorSurface.getByTestId("hls-video-player").evaluate((video) => video.currentTime),
      monitorSurface.getByTestId("hls-video-player").evaluate((video) => video.currentTime),
    ]);
    assert.ok(
      Math.abs(videoPositions[0] - videoPositions[1]) < 1,
      `${runtime}: Monitor joins the projector's in-progress video (source=${videoPositions[0].toFixed(2)}s, monitor=${videoPositions[1].toFixed(2)}s)`,
    );
    assert.equal(await monitorSurface.getByTestId("monitor-next-slide-layout").count(), 0, `${runtime}: monitor destination adopts projector content-only layout`);
    assert.equal(await monitorSurface.getByTestId("projector-clock-timer").count(), 0, `${runtime}: monitor uses the source's hidden clock and timer defaults`);
    assert.match(await monitorSurface.innerText(), /Sanctuary message/, `${runtime}: monitor physically renders the projector source content`);
    assert.equal(await page.getByTestId("preview-Stage").getAttribute("data-rendering-output-id"), "projector", `${runtime}: the effective monitor preview identifies the projector as renderer`);
    assert.equal(await page.getByTestId("preview-Stage").getAttribute("data-render-mode"), "effective", `${runtime}: the main monitor preview is effective`);
    const stageExpandPreview = stagePreview.getByRole("button", { name: "Expand mirror display preview" });
    assert.equal(await stageExpandPreview.getAttribute("aria-expanded"), "false", `${runtime}: mirroring leaves the stage's secondary preview collapsed`);
    assert.equal(await page.getByTestId("preview-Staged for Stage").count(), 0, `${runtime}: collapsed stage preview does not mount staged content`);
    await stageExpandPreview.click();
    assert.equal(await page.getByTestId("preview-Staged for Stage").getAttribute("data-rendering-output-id"), "monitor", `${runtime}: the independently staged monitor preview keeps its own renderer`);
    assert.equal(await page.getByTestId("preview-Staged for Stage").getAttribute("data-render-mode"), "independent", `${runtime}: the staged monitor preview is independent`);
    await stagePreview.getByRole("button", { name: "Stop mirroring" }).click();
    await page.waitForFunction(() =>
      window.__multiDisplayStore.getState().presentation.outputs.monitor?.followingOutputId === "",
    );
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="fixture-display-monitor"]')?.getAttribute("data-render-profile") === "monitor" &&
      document.querySelector('[data-testid="fixture-display-monitor"]')?.getAttribute("data-rendered-name") === "Stage message",
    );
    await monitorSurface.getByTestId("monitor-next-slide-layout").waitFor();

    // Return to the auxiliary controller and exercise its scoped display
    // settings plus the separate church registry manager.
    await page.getByTestId("switch-controller").click();
    await page.getByTestId("preview-TV2").waitFor();
    await page.getByRole("button", { name: "Open display configuration" }).click();
    const displayConfiguration = page.getByTestId("display-configuration");
    assert.equal(await displayConfiguration.getByLabel("Name for TVs").count(), 1, `${runtime}: Displays opens filtered to the active controller's TVs`);
    assert.equal(await displayConfiguration.getByLabel("Name for TV2").count(), 1, `${runtime}: Displays opens filtered to the active controller's TV2`);
    await assertVisibleDisplayCard(displayConfiguration, "TVs", runtime);
    await assertVisibleDisplayCard(displayConfiguration, "TV2", runtime);
    assert.equal(await displayConfiguration.getByLabel("Name for Sanctuary").count(), 0, `${runtime}: the initial view hides another controller's display`);
    assert.equal(await displayConfiguration.getByRole("radio").count(), 0, `${runtime}: controller display settings have no scope selector`);
    await displayConfiguration.getByRole("button", { name: "Display configuration actions" }).click();
    await page.getByRole("menuitem", { name: "Manage church display registry" }).click();
    await displayConfiguration.getByRole("heading", { name: "Church display registry" }).waitFor();
    assert.equal(await displayConfiguration.getByLabel("Name for Sanctuary").count(), 1, `${runtime}: registry manager exposes another controller's display`);
    assert.match(await displayConfiguration.innerText(), /Foyer Board/, `${runtime}: registry manager includes pull displays`);
    await displayConfiguration.getByRole("button", { name: "Add display" }).click();
    await page.getByLabel("New display name").fill("Registry Lobby");
    await page.getByRole("button", { name: "Create display" }).click();
    await page.waitForFunction(() => window.__multiDisplayStore.getState().displayOutputs.list.some((output) => output.name === "Registry Lobby"));
    assert.equal(await page.evaluate(() => {
      const output = window.__multiDisplayStore.getState().displayOutputs.list.find((candidate) => candidate.name === "Registry Lobby");
      return window.__multiDisplayStore.getState().controllerProfiles.list.find((profile) => profile.id === "controller_tvs")?.outputIds.includes(output?.id) ?? false;
    }), false, `${runtime}: a display created in the church registry stays unassigned`);
    await displayConfiguration.getByRole("link", { name: "Back to controller displays" }).click();

    await displayConfiguration.getByRole("button", { name: "Add display" }).click();
    await page.getByRole("button", { name: "Use existing" }).click();
    const existingDisplay = page.getByRole("combobox", { name: "Existing display" });
    await existingDisplay.click();
    await page.getByRole("option", { name: /Registry Lobby.*Projector/ }).click();
    await page.getByRole("button", { name: "Use existing" }).click();
    await page.waitForFunction(() => {
      const output = window.__multiDisplayStore.getState().displayOutputs.list.find((candidate) => candidate.name === "Registry Lobby");
      return output && window.__multiDisplayStore.getState().controllerProfiles.list.find((profile) => profile.id === "controller_tvs")?.outputIds.includes(output.id);
    });
    await displayConfiguration.getByRole("button", { name: "Add display" }).click();
    await page.getByRole("button", { name: "Use existing" }).click();
    await page.getByRole("combobox", { name: "Existing display" }).click();
    await page.getByRole("option", { name: /Sanctuary.*Projector/ }).click();
    assert.equal(await page.getByText(/This display is shared/).isVisible(), true, `${runtime}: assigning a shared display explains last-send-wins behavior`);
    await page.getByRole("button", { name: "Use existing" }).click();
    await page.waitForFunction(() => window.__multiDisplayStore.getState().controllerProfiles.list.find((profile) => profile.id === "controller_tvs")?.outputIds.includes("projector"));
    assert.equal(await displayConfiguration.getByLabel("Name for Sanctuary").count(), 1, `${runtime}: assigning an existing display adds one row`);
    await assertVisibleDisplayCard(displayConfiguration, "Sanctuary", runtime);
    assert.ok(await page.evaluate(() => window.__multiDisplayStore.getState().displayOutputs.list.some((output) => output.id === "projector")), `${runtime}: assignment keeps the church-wide display intact`);

    await displayConfiguration.getByRole("button", { name: "Add display" }).click();
    await page.getByRole("button", { name: "Create new" }).click();
    const newDisplayName = page.getByLabel("New display name");
    await newDisplayName.fill("Lobby Extra");
    assert.equal(await page.getByRole("group", { name: "Initial controller assignment" }).count(), 0, `${runtime}: creation has no multi-controller assignment editor`);
    await page.getByRole("button", { name: "Create display" }).click();
    await page.waitForFunction(() => window.__multiDisplayStore.getState().displayOutputs.list.some((output) => output.name === "Lobby Extra"));
    await page.waitForFunction(() => {
      const output = window.__multiDisplayStore.getState().displayOutputs.list.find((candidate) => candidate.name === "Lobby Extra");
      return output && window.__multiDisplayStore.getState().controllerProfiles.list.find((profile) => profile.id === "controller_tvs")?.outputIds.includes(output.id);
    });
    await assertVisibleDisplayCard(displayConfiguration, "Lobby Extra", runtime);
    const newDisplay = await page.evaluate(async (runtimeName) => {
      const output = window.__multiDisplayStore.getState().displayOutputs.list.find((candidate) => candidate.name === "Lobby Extra");
      const mirrorSettings = await window.__multiDisplayReadRemote(`churches/multi-display-${runtimeName}-fixture/data/displayMirrorSettings`);
      return mirrorSettings?.[output?.id];
    }, runtime.toLowerCase());
    assert.equal(newDisplay?.configured, true, `${runtime}: the new display persists an explicit mirror configuration`);
    assert.deepEqual(newDisplay?.sourceIds ?? [], [], `${runtime}: the explicit configuration has no allowed sources`);
    assert.equal(newDisplay?.preferredSourceId, "", `${runtime}: the empty configuration has no preferred source`);
    await page.getByLabel("New display name").waitFor({ state: "detached" });
    await displayConfiguration.getByRole("button", { name: "Display configuration actions" }).click();
    assert.equal(await page.getByRole("menuitem", { name: "Manage church display registry" }).count(), 1, `${runtime}: controller settings retain a path to unassigned-display management`);
    await page.keyboard.press("Escape");
    const tv2SettingsRow = displayConfiguration.getByLabel("Name for TV2").locator("xpath=ancestor::li[1]");
    assert.equal((await tv2SettingsRow.getByRole("combobox", { name: "Mirror source" }).innerText()).trim(), "TVs", `${runtime}: the configured source persists as one selected choice`);
    await page.setViewportSize({ width: 768, height: 1024 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${runtime}: the display workflow fits a narrow tablet width without horizontal overflow`);
    if (screenshotDirectory && runtime === "Chromium") {
      await displayConfiguration.screenshot({ path: join(screenshotDirectory, `${runtime.toLowerCase()}-controller-displays-narrow.png`) });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    if (screenshotDirectory && runtime === "Chromium") {
      await displayConfiguration.screenshot({ path: join(screenshotDirectory, `${runtime.toLowerCase()}-controller-displays-desktop.png`) });
    }
    await page.getByRole("button", { name: "Close display configuration" }).click();

    const dataPath = `churches/multi-display-${runtime.toLowerCase()}-fixture/data`;
    await page.evaluate(() => window.__multiDisplaySetHeldSource("TVs before deletion"));
    await page.waitForFunction(() => window.__multiDisplayStore.getState().presentation.outputs.out_tvs?.info?.name === "TVs before deletion");
    await page.waitForFunction(async (path) => {
      const source = await window.__multiDisplayReadRemote(`${path}/presentation/outputs/out_tvs`);
      return source?.info?.name === "TVs before deletion";
    }, dataPath);

    await page.getByTestId("preview-TV2").getByRole("button", { name: "Mirror TVs" }).click();
    await page.waitForFunction(() => window.__multiDisplayStore.getState().presentation.outputs.out_tv2?.followingOutputId === "out_tvs");
    await page.waitForFunction(() => document.querySelector('[data-testid="preview-TV2"]')?.getAttribute("data-rendering-output-id") === "out_tvs");
    assert.equal(await page.getByTestId("preview-TV2").getAttribute("data-render-mode"), "effective", `${runtime}: live TV2 preview uses effective rendering identity`);
    const tv2PreviewToggle = tv2.getByRole("button", { name: /Expand mirror display preview|Collapse mirror display preview/ });
    if (await tv2PreviewToggle.getAttribute("aria-expanded") === "false") await tv2PreviewToggle.click();
    assert.equal(await page.getByTestId("preview-Staged for TV2").getAttribute("data-rendering-output-id"), "out_tv2", `${runtime}: staged TV2 preview keeps its own rendering identity`);
    assert.equal(await page.getByTestId("preview-Staged for TV2").getAttribute("data-render-mode"), "independent", `${runtime}: staged TV2 preview is independent while mirroring`);
    assert.equal(await tv2Surface.getByTestId("projector-clock-timer").count(), 0, `${runtime}: TV2 adopts the source's hidden clock and timer settings`);

    await page.getByRole("button", { name: "Open display configuration" }).click();
    const tvsRow = displayConfiguration.getByLabel("Name for TVs").locator("xpath=ancestor::li[1]");
    await tvsRow.getByRole("button", { name: "More options for TVs" }).click();
    await page.getByRole("menuitem", { name: "Delete church-wide" }).click();
    const deleteDialog = page.getByRole("dialog", { name: "Delete display church-wide" });
    await deleteDialog.getByRole("button", { name: "Delete display" }).click();
    await page.waitForFunction(() => !window.__multiDisplayStore.getState().displayOutputs.list.some((output) => output.id === "out_tvs"));
    await page.waitForFunction(async (path) => {
      const output = await window.__multiDisplayReadRemote(`${path}/presentation/outputs/out_tv2`);
      return output?.followingSnapshot?.info?.name === "TVs before deletion" && output.followingSnapshot.renderSettings?.showClock === false;
    }, dataPath);
    assert.equal(await tv2Surface.getByTestId("projector-clock-timer").count(), 0, `${runtime}: source deletion holds the original source appearance`);

    const registryAfterDelete = await page.evaluate(() => window.__multiDisplayStore.getState().displayOutputs.list);
    await page.evaluate(async ({ registry, dataPath }) => {
      const mirrorSettings = await window.__multiDisplayReadRemote(`${dataPath}/displayMirrorSettings`);
      window.__multiDisplayMarkHeldReload();
      await window.__multiDisplayReplaceRegistry(
        [...registry, {
          id: "out_tvs",
          type: "projector",
          name: "TVs restored",
          order: 3,
          enabled: true,
          settings: { showClock: true, showTimer: true, showBackground: true },
        }],
        { ...mirrorSettings, out_tv2: { configured: true, sourceIds: [], preferredSourceId: "" } },
      );
    }, { registry: registryAfterDelete, dataPath });
    const heldBeforeReload = await page.evaluate(async (path) => ({
      local: window.__multiDisplayStore.getState().presentation.outputs.out_tv2?.followingSnapshot,
      remote: await window.__multiDisplayReadRemote(`${path}/presentation/outputs/out_tv2`),
    }), dataPath);
    assert.equal(heldBeforeReload.local?.renderSettings?.showClock, false, `${runtime}: source restore keeps the held frame's local appearance`);
    assert.equal(heldBeforeReload.remote?.followingSnapshot?.renderSettings?.showClock, false, `${runtime}: source restore keeps the held frame's persisted appearance`);
    await page.reload();
    await page.getByRole("heading", { name: "Multi-display fixture" }).waitFor({ timeout: 15000 });
    try {
      await page.waitForFunction(() => window.__multiDisplayStore.getState().presentation.outputs.out_tv2?.followingSnapshot?.info?.name === "TVs before deletion", null, { timeout: 8000 });
    } catch (error) {
      const diagnostic = await page.evaluate(async (path) => {
        const state = window.__multiDisplayStore.getState();
        return {
          slot: state.presentation.outputs.out_tv2 && {
            followingOutputId: state.presentation.outputs.out_tv2.followingOutputId,
            followingSnapshot: state.presentation.outputs.out_tv2.followingSnapshot,
          },
          outputs: state.displayOutputs.list,
          mirrorSettings: state.displayMirrorSettings.raw,
          remote: await window.__multiDisplayReadRemote(`${path}/presentation/outputs/out_tv2`),
        };
      }, dataPath);
      throw new Error(`${runtime}: held frame did not hydrate after reload: ${JSON.stringify(diagnostic)}`, { cause: error });
    }
    assert.equal(await page.getByTestId("fixture-display-out_tv2").getAttribute("data-rendered-name"), "TVs before deletion", `${runtime}: reload restores held content`);
    assert.equal(await page.getByTestId("fixture-display-out_tv2").getAttribute("data-render-profile"), "projector", `${runtime}: reload restores held render profile`);
    assert.equal(
      await page.getByTestId("fixture-display-out_tv2").getByTestId("projector-clock-timer").count(),
      0,
      `${runtime}: changed source settings do not alter held appearance after reload; held=${JSON.stringify(await page.evaluate(() => window.__multiDisplayStore.getState().presentation.outputs.out_tv2?.followingSnapshot))}`,
    );
    assert.deepEqual(errors, [], `${runtime}: no browser runtime errors`);
  };

  browser = await chromium.launch({ headless: true });
  const browserContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const browserPage = await browserContext.newPage();
  await checkController(browserPage, "Chromium");
  await browserContext.close();
  await browser.close();
  browser = undefined;

  if (realPreviewVisualOnly) console.log("Real display source and staged previews passed desktop and narrow layout checks in Chromium.");
  const electronUserData = join(buildDir, "electron-user-data");
  await mkdir(electronUserData, { recursive: true });
  const electronEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key !== "ELECTRON_RUN_AS_NODE"),
  );
  electronEnv.WORSHIPSYNC_E2E_USER_DATA = electronUserData;
  electronProcess = spawn(
    electronPath,
    [resolve(clientRoot, "e2e/multi-display-electron-main.cjs"), url],
    {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: electronEnv,
    },
  );
  let electronLogs = "";
  electronProcess.stdout.setEncoding("utf8").on("data", (chunk) => { electronLogs += chunk; });
  electronProcess.stderr.setEncoding("utf8").on("data", (chunk) => { electronLogs += chunk; });
  const debugUrl = `http://127.0.0.1:${electronDebugPort}`;
  let debugReady = false;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (electronProcess.exitCode !== null) break;
    try {
      const response = await fetch(`${debugUrl}/json/version`);
      if (response.ok) {
        debugReady = true;
        break;
      }
    } catch {
      // Electron has not opened its isolated debugging port yet.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  }
  assert.equal(debugReady, true, `Electron did not expose its test window: ${electronLogs}`);
  desktop = await chromium.connectOverCDP(debugUrl, { timeout: 10000 });
  const desktopContext = desktop.contexts()[0];
  desktopPage = desktopContext?.pages()[0];
  assert.ok(desktopPage, "Electron opened a browser window for the fixture");
  await checkController(desktopPage, "Electron");
  await desktopPage.close();
  desktopPage = undefined;
  await desktop.close();
  desktop = undefined;
  if (electronProcess.exitCode === null) {
    await stopChildProcessTree(electronProcess);
    electronProcess = undefined;
  }
  console.log(realPreviewVisualOnly
    ? "Real display source and staged previews passed in Chromium and Electron."
    : "Multi-display rendering and video sync passed in Chromium and Electron with isolated Firebase fixtures.");
} finally {
  await desktopPage?.close().catch(() => undefined);
  await desktop?.close().catch(() => undefined);
  await stopChildProcessTree(electronProcess);
  await stopChildProcessTree(databaseEmulatorProcess);
  await browser?.close().catch(() => undefined);
  await new Promise((resolveClose) => server?.close(() => resolveClose()) ?? resolveClose());
  if (buildDir && resolve(buildDir).startsWith(`${resolve(tmpdir())}${sep}`) && basename(buildDir).startsWith("worshipsync-multi-display-")) {
    await rm(buildDir, { recursive: true, force: true });
  }
}
