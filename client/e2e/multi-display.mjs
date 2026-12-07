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
const virtualModules = new Map([
  ["\0multi-display-preview", `import React from "react"; export default function PresentationPreview(props){ return React.createElement("section", {"data-testid": "preview-" + props.name, "data-info-name": props.info?.name ?? "", "data-live": String(!!props.isTransmitting), "data-video-position": props.info?.videoPlayback?.positionSeconds ?? ""}, React.createElement("strong", null, props.name), !props.minimalHeader && React.createElement("button", {type:"button", role:"switch", "aria-label":"Live", "aria-checked":!!props.isTransmitting, onClick:props.toggleIsTransmitting}, "Live"), props.footer); }`],
  ["\0multi-display-active-controller", `import React, { useContext } from "react"; import { useSelector } from "react-redux"; import { selectControllerProfiles } from "/src/store/controllerProfilesSlice.ts"; import { resolveControllerProfile, PRESENTATION_CONTROLLER_ID } from "/src/utils/controllerProfiles.ts"; const Context = React.createContext(PRESENTATION_CONTROLLER_ID); export const useActiveControllerProfile = () => { const id = useContext(Context); const profiles = useSelector(selectControllerProfiles); return resolveControllerProfile(profiles, id); }; export default Context;`],
  ["\0multi-display-board-alias", `export const useResolvedBoardDisplayAlias = () => "";`],
  ["\0multi-display-board-preview", `export default function BoardMonitorPreview(){ return null; }`],
]);

const fixturePlugin = {
  name: "multi-display-controller-fixture",
  enforce: "pre",
  resolveId(source, importer) {
    const normalized = importer?.replaceAll("\\", "/") ?? "";
    if (source.endsWith("/context/activeController") || source === "../src/context/activeController" || source === "../../context/activeController") return "\0multi-display-active-controller";
    if (normalized.includes("/containers/TransmitHandler/") && source.includes("components/Presentation/PresentationPreview")) return "\0multi-display-preview";
    if (normalized.endsWith("/TransmitHandler.tsx") && source === "./BoardMonitorPreview") return "\0multi-display-board-preview";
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
      window.__multiDisplayStore.getState().presentation.outputs.projector.info.name === "Sanctuary message" &&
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

    const tvSourceSelector = tvs.getByRole("combobox", { name: "Choose mirror source for TVs" });
    await tvSourceSelector.click();
    await page.getByRole("option", { name: "Stage (Monitor)" }).click();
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
    await tv2.getByRole("button", { name: "Mirror Sanctuary (Projector)" }).click();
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
    assert.equal(await page.getByTestId("preview-Staged for TV2").getAttribute("data-info-name"), "TV2 staged message", `${runtime}: destination staging stays independent`);
    const mirroredState = await page.evaluate((path) => window.__multiDisplayReadRemote(path), presentationOutputsPath);
    assert.equal(
      (mirroredState?.out_tv2?.stagedInfo ?? mirroredState?.out_tv2?.info)?.name ?? null,
      "TV2 staged message",
      `${runtime}: Firebase retains the destination stage while mirroring; remote=${JSON.stringify(mirroredState)}`,
    );
    const sourceSelector = tv2.getByRole("combobox", { name: "Choose mirror source for TV2" });
    await sourceSelector.click();
    await page.getByRole("option", { name: "TVs (Projector)" }).click();
    try {
      await page.waitForFunction(() =>
        window.__multiDisplayStore.getState().presentation.outputs.out_tv2?.followingOutputId === "out_tvs",
        null,
        { timeout: 3000 },
      );
    } catch (error) {
      throw new Error(`${runtime}: source selector did not switch; state=${JSON.stringify(await page.evaluate(() => window.__multiDisplayDebug()))}; browserErrors=${errors.join(" | ")}`, { cause: error });
    }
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
      `${runtime}: TV2 switches source without stopping; state=${JSON.stringify(await page.evaluate(() => window.__multiDisplayDebug()))}`,
    );
    await sourceSelector.click();
    await page.getByRole("option", { name: "Sanctuary (Projector)" }).click();
    await page.waitForFunction(() =>
      window.__multiDisplayStore.getState().presentation.outputs.out_tv2?.followingOutputId === "projector",
      null,
      { timeout: 3000 },
    );
    await page.waitForFunction(async (path) => {
      const outputs = await window.__multiDisplayReadRemote(path);
      return outputs?.out_tv2?.followingOutputId === "projector";
    }, presentationOutputsPath, { timeout: 2000 });
    await page.waitForFunction(
      () => !window.__multiDisplayStore.getState().presentation.pendingMirrorChanges.out_tv2,
      null,
      { timeout: 5000 },
    );
    await page.waitForFunction(
      () => document.querySelector('[data-testid="preview-TV2"]')?.getAttribute("data-info-name") === "Sanctuary message",
      null,
      { timeout: 3000 },
    );
    await tv2.getByRole("button", { name: "Stop mirroring" }).click();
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
    await stagePreview.getByRole("button", { name: "Mirror Sanctuary (Projector)" }).click();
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
    assert.match(await monitorSurface.innerText(), /Sanctuary message/, `${runtime}: monitor physically renders the projector source content`);
    await stagePreview.getByRole("button", { name: "Stop mirroring" }).click();
    await page.waitForFunction(() =>
      window.__multiDisplayStore.getState().presentation.outputs.monitor?.followingOutputId === "",
    );
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="fixture-display-monitor"]')?.getAttribute("data-render-profile") === "monitor" &&
      document.querySelector('[data-testid="fixture-display-monitor"]')?.getAttribute("data-rendered-name") === "Stage message",
    );
    await monitorSurface.getByTestId("monitor-next-slide-layout").waitFor();
    assert.deepEqual(errors, [], `${runtime}: no browser runtime errors`);
  };

  browser = await chromium.launch({ headless: true });
  const browserContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const browserPage = await browserContext.newPage();
  await checkController(browserPage, "Chromium");
  await browserContext.close();
  await browser.close();
  browser = undefined;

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
  console.log("Multi-display rendering and video sync passed in Chromium and Electron with isolated Firebase fixtures.");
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
