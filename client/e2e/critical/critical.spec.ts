import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";

const baseURL = process.env.CRITICAL_E2E_BASE_URL || "http://127.0.0.1/";
const authHost = process.env.CRITICAL_E2E_AUTH_EMULATOR_HOST || "127.0.0.1:1";
const databaseHost = process.env.CRITICAL_E2E_DATABASE_EMULATOR_HOST || "127.0.0.1:2";
const projectId = process.env.CRITICAL_E2E_PROJECT_ID || "demo-worshipsync-critical-e2e";
const churchId = process.env.CRITICAL_E2E_CHURCH_ID || "critical-e2e-unconfigured";
const databaseName = process.env.CRITICAL_E2E_DATABASE_NAME || "rtdb_critical-e2e-unconfigured";
const fixtureSecret = process.env.CRITICAL_E2E_FIXTURE_SECRET || "";
const email = process.env.CRITICAL_E2E_EMAIL || "";
const password = process.env.CRITICAL_E2E_PASSWORD || "";
const displayTokens = {
  projector: process.env.CRITICAL_E2E_PROJECTOR_TOKEN || "",
  monitor: process.env.CRITICAL_E2E_MONITOR_TOKEN || "",
  lateProjector: process.env.CRITICAL_E2E_LATE_PROJECTOR_TOKEN || "",
};

type Fixture = {
  context: BrowserContext;
  page: Page;
  surface: "human" | "projector" | "monitor";
  initializationMs?: number;
  fixtureProvisioningMs?: number;
  initializationFailureDiagnostics?: Record<string, unknown>;
  blockedRequests: string[];
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: string[];
  couchHttpErrors: string[];
  firebaseWritePaths: string[];
  firebaseSocketOpenCount: () => number;
  firebaseSocketCloseCount: () => number;
  disconnectFirebaseRealtime: () => Promise<void>;
  reconnectFirebaseRealtime: () => void;
  holdNextDisplayOutputWrite: () => void;
  heldDisplayOutputWriteCount: () => number;
  releaseHeldDisplayOutputWrites: () => void;
};
type Publication = {
  reset(): Promise<void>;
  pull(): Promise<void>;
  prepare(): Promise<{ settings: Record<string, unknown>; documentId?: string; revision?: string } | undefined>;
  reserve(): Promise<number | undefined>;
  change(value: number): Promise<{ settings: Record<string, unknown>; documentId?: string; revision?: string } | undefined>;
  publish(sequence: number, saved: { settings: Record<string, unknown>; documentId?: string; revision?: string }, value: number): Promise<string>;
  readRTDB(): Promise<Record<string, unknown> | null>;
  readSavedSettings(): Promise<Record<string, unknown>>;
  readDisplayOutputs(): Promise<Record<string, Record<string, unknown>> | null>;
  readPresentation(): Promise<Record<string, unknown> | null>;
  clearRTDB(): Promise<void>;
  resetBaseline(): Promise<void>;
};

let currentFixtures: Fixture[] = [];
let preflightController: Fixture | undefined;
let preflightProjector: Fixture | undefined;
let preflightReport: Record<string, unknown> = {};

const redact = (input: unknown) => {
  let value = String(input ?? "");
  for (const secret of [email, password, fixtureSecret, ...Object.values(displayTokens)].filter(Boolean)) {
    value = value.split(secret).join("[redacted]");
  }
  return value
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/\beyJ[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]{8,}(?:\.[a-zA-Z0-9_-]*)?\b/g, "[redacted-jwt]")
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[redacted-email]")
    .replace(/([?#])[^\s#]*/g, "$1[redacted]")
    .slice(0, 2_000);
};
const sanitizeValue = (value: unknown): unknown => {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, sanitizeValue(entry)]));
  }
  return value;
};

test.beforeEach(() => {
  currentFixtures = [];
  if (!process.env.CRITICAL_E2E_BASE_URL || !process.env.CRITICAL_E2E_FIXTURE_SECRET || !process.env.CRITICAL_E2E_EMAIL || !process.env.CRITICAL_E2E_PASSWORD || !Object.values(displayTokens).every(Boolean)) {
    throw new Error("Critical E2E runtime configuration is incomplete.");
  }
});

const allowedOrigins = new Set([
  new URL(baseURL).origin,
  `http://${authHost}`,
  `http://${databaseHost}`,
]);
const isAllowedURL = (raw: string) => {
  if (raw.startsWith("data:") || raw.startsWith("blob:")) return true;
  try { return allowedOrigins.has(new URL(raw).origin); } catch { return false; }
};

async function createContext(browser: Browser, surface: Fixture["surface"], tokenOverride?: string): Promise<Fixture> {
  const context = await browser.newContext({ serviceWorkers: "block" });
  try {
    return await configureContext(context, surface, tokenOverride);
  } catch (error) {
    await context.close().catch(() => undefined);
    throw error;
  }
}

async function configureContext(context: BrowserContext, surface: Fixture["surface"], tokenOverride?: string): Promise<Fixture> {
  const blockedRequests: string[] = [];
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: string[] = [];
  const couchHttpErrors: string[] = [];
  const firebaseWritePaths: string[] = [];
  const firebaseSockets = new Set<{ close: (options?: { code?: number; reason?: string }) => Promise<void> }>();
  const heldMonitorWrites: Array<() => void> = [];
  let firebaseBlocked = false;
  let holdMonitorWrite = false;
  let openedFirebaseSockets = 0;
  let closedFirebaseSockets = 0;
  await context.route("**/*", async (route) => {
    const url = route.request().url();
    if (!isAllowedURL(url)) {
      blockedRequests.push(new URL(url).origin);
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });
  context.on("requestfailed", (request) => {
    failedRequests.push(redact(`${request.method()} ${new URL(request.url()).origin}${new URL(request.url()).pathname} ${request.failure()?.errorText || "request failed"}`));
  });
  context.on("response", (response) => {
    const url = new URL(response.url());
    if (url.origin === new URL(baseURL).origin && url.pathname.startsWith("/__e2e/couch/") && response.status() >= 400) {
      couchHttpErrors.push(redact(`${response.request().method()} ${url.pathname} HTTP ${response.status()}`));
    }
  });
  if (typeof context.routeWebSocket !== "function") throw new Error("Critical E2E requires Playwright WebSocket routing for egress isolation.");
  await context.routeWebSocket("**/*", (socket) => {
    const url = socket.url();
    const httpURL = url.replace(/^ws:/, "http:").replace(/^wss:/, "https:");
    if (!isAllowedURL(httpURL)) {
      blockedRequests.push(new URL(httpURL).origin);
      socket.close();
      return;
    }
    const socketUrl = new URL(url);
    if (socketUrl.port === databaseHost.split(":")[1]) {
      if (firebaseBlocked) {
        void socket.close({ code: 1001, reason: "controlled Firebase outage" });
        return;
      }
      openedFirebaseSockets += 1;
      firebaseSockets.add(socket);
      const serverSocket = socket.connectToServer();
      let closeRecorded = false;
      const recordClosed = () => {
        if (closeRecorded) return;
        closeRecorded = true;
        closedFirebaseSockets += 1;
        firebaseSockets.delete(socket);
      };
      // Registering onClose disables Playwright's default close forwarding.
      // Close the other half explicitly so the Firebase emulator releases the
      // RTDB connection and the client must exercise its reconnect lifecycle.
      socket.onClose((code, reason) => {
        recordClosed();
        void serverSocket.close({ code, reason });
      });
      socket.onMessage((message) => {
        const payload = message.toString();
        let writePath = "";
        try {
          const frame = JSON.parse(payload);
          const action = frame?.d?.a;
          if (action === "p" || action === "m") {
            writePath = typeof frame?.d?.b?.p === "string" ? frame.d.b.p : "";
            if (writePath && firebaseWritePaths.length < 100) firebaseWritePaths.push(writePath.slice(0, 240));
          }
        } catch { /* Firebase also sends non-JSON control frames. */ }
        if (surface === "human" && holdMonitorWrite && /(?:^|\/)displayOutputs(?:\/|$)/i.test(writePath)) {
          holdMonitorWrite = false;
          heldMonitorWrites.push(() => serverSocket.send(message));
          return;
        }
        serverSocket.send(message);
      });
      return;
    }
    socket.connectToServer();
  });
  const displayToken = tokenOverride ?? (surface === "projector" || surface === "monitor" ? displayTokens[surface] : "");
  await context.addInitScript((config) => {
    sessionStorage.setItem("worshipsync.startup-diagnostics.mode", "normal");
    if (config) localStorage.setItem("worshipsync_display_token", config);
  }, displayToken);
  const page = await context.newPage();
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(redact(message.text()));
  });
  page.on("pageerror", (error) => pageErrors.push(redact(error.message)));
  const fixture: Fixture = {
    context,
    page,
    surface,
    blockedRequests,
    consoleErrors,
    pageErrors,
    failedRequests,
    couchHttpErrors,
    firebaseWritePaths,
    firebaseSocketOpenCount: () => openedFirebaseSockets,
    firebaseSocketCloseCount: () => closedFirebaseSockets,
    disconnectFirebaseRealtime: async () => {
      firebaseBlocked = true;
      await Promise.allSettled([...firebaseSockets].map((socket) => socket.close({ code: 1001, reason: "controlled Firebase outage" })));
    },
    reconnectFirebaseRealtime: () => { firebaseBlocked = false; },
    holdNextDisplayOutputWrite: () => {
      if (holdMonitorWrite || heldMonitorWrites.length) throw new Error("A Firebase display output write is already held.");
      holdMonitorWrite = true;
    },
    heldDisplayOutputWriteCount: () => heldMonitorWrites.length,
    releaseHeldDisplayOutputWrites: () => {
      holdMonitorWrite = false;
      heldMonitorWrites.splice(0).forEach((release) => release());
    },
  };
  currentFixtures.push(fixture);
  return fixture;
}

async function readCurrentBootstrap(page: Page) {
  return page.evaluate(async () => {
    const displayToken = localStorage.getItem("worshipsync_display_token");
    const response = await fetch("/api/auth/me", {
      credentials: "include",
      headers: displayToken ? { "x-display-token": displayToken } : {},
    });
    return response.ok ? response.json() : null;
  });
}

async function prepareHuman(browser: Browser, seedFixture = false): Promise<Fixture> {
  const startedAt = Date.now();
  const fixture = await createContext(browser, "human");
  try {
    const deviceId = `critical-e2e-${randomUUID()}`;
    const identity = await fixture.page.evaluate(() => ({ userAgent: navigator.userAgent, platform: navigator.platform }));
    const trust = await fixture.page.request.post(`${baseURL}/__e2e/trust-device`, {
      headers: { "x-critical-e2e-secret": fixtureSecret! },
      data: { deviceId, ...identity },
    });
    if (trust.status() !== 204) throw new Error(`Synthetic trusted-device preparation failed (HTTP ${trust.status()}).`);
    await fixture.page.addInitScript((id) => localStorage.setItem("worshipsync_device_id", id), deviceId);
    await fixture.page.addInitScript((config) => { (window as any).__criticalFixtureConfig = config; }, {
      email,
      password,
      churchId,
      databaseName,
      deviceId,
      seedFixture,
    });
    await fixture.page.goto(`${baseURL}/e2e/critical/seed.html`);
    await expect.poll(async () => await fixture.page.locator("body").getAttribute("data-ready") || await fixture.page.locator("body").getAttribute("data-error"), { timeout: 45_000 }).toBeTruthy();
    if (await fixture.page.locator("body").getAttribute("data-error")) {
      throw new Error(await fixture.page.locator("#critical-fixture").innerText());
    }
    const fixtureProvisioningMs = await fixture.page.locator("body").getAttribute("data-fixture-provisioning-ms");
    await fixture.page.goto(`${baseURL}/#/controller`);
    await expect(fixture.page).toHaveURL(/#\/controller(?:$|\?)/, { timeout: 45_000 });
    await expect(fixture.page.getByTestId("controller-outline-picker")).toContainText("Critical E2E Outline", { timeout: 90_000 });
    await expect(fixture.page.locator("#service-items-list").getByRole("button", { name: "Critical E2E Song", exact: true })).toBeVisible();
    const bootstrap = await readCurrentBootstrap(fixture.page);
    expect(bootstrap?.authenticated, "human bootstrap authentication").toBe(true);
    expect(bootstrap?.churchId, "human bootstrap church").toBe(churchId);
    expect(bootstrap?.user?.uid, "human bootstrap operator").toBe(process.env.CRITICAL_E2E_USER_ID);
    if (seedFixture) fixture.fixtureProvisioningMs = Number(fixtureProvisioningMs || 0);
    const mode = await fixture.page.evaluate(() => (window as any).__worshipSyncStartupDiagnostics?.getMode?.());
    expect(mode, "normal application initialization mode").toBe("normal");
    if (seedFixture) {
      await expect.poll(async () => {
        const snapshot = await fixture.page.evaluate(() => (window as any).__worshipSyncStartupDiagnostics?.snapshot?.());
        const events = snapshot?.recentEvents ?? [];
        const ready = (subsystem: string) => events.some((event: any) => event.subsystem === subsystem && event.event === "database-setup.ready");
        return { content: ready("content"), bible: ready("bible") };
      }, { timeout: 30_000, message: "normal content and Bible database setup" }).toEqual({ content: true, bible: true });
    }
    fixture.initializationMs = Date.now() - startedAt;
    return fixture;
  } catch (error) {
    const diagnostics = sanitizeValue({
      url: redact(fixture.page.url()),
      body: redact(await fixture.page.locator("body").innerText().catch(() => "unavailable")),
      startup: await fixture.page.evaluate(() => (window as any).__worshipSyncStartupDiagnostics?.snapshot?.()).catch(() => null),
      consoleErrors: fixture.consoleErrors,
      pageErrors: fixture.pageErrors,
      failedRequests: fixture.failedRequests,
      couchHttpErrors: fixture.couchHttpErrors,
      firebaseWritePaths: fixture.firebaseWritePaths,
      blockedRequests: fixture.blockedRequests,
      firebaseRealtime: { opened: fixture.firebaseSocketOpenCount(), closed: fixture.firebaseSocketCloseCount() },
    }) as Record<string, unknown>;
    fixture.initializationFailureDiagnostics = diagnostics;
    await fixture.context.close().catch(() => undefined);
    const message = error instanceof Error ? error.message : String(error);
    const enrichedError = new Error(message) as Error & { sanitizedDiagnostics?: unknown };
    enrichedError.sanitizedDiagnostics = diagnostics;
    throw enrichedError;
  }
}

async function prepareDisplay(browser: Browser, surface: "projector" | "monitor" = "projector", tokenOverride?: string): Promise<Fixture> {
  const startedAt = Date.now();
  const fixture = await createContext(browser, surface, tokenOverride);
  try {
    await fixture.page.goto(`${baseURL}/#/${surface === "projector" ? "projector-full" : "monitor"}`);
    await expect(fixture.page).toHaveURL(new RegExp(`#/${surface === "projector" ? "projector-full" : "monitor"}(?:$|\\?)`), { timeout: 45_000 });
    if (surface === "monitor") {
      const fullscreenGate = fixture.page.getByRole("button", { name: "Click to go Fullscreen" });
      await expect(fullscreenGate).toBeVisible({ timeout: 45_000 });
      await fullscreenGate.click();
      await expect.poll(() => fixture.page.evaluate(() => Boolean(document.fullscreenElement)), { timeout: 10_000 })
        .toBe(true);
    }
    await expect(fixture.page.getByTestId("display-box-transition-stage")).toBeVisible({ timeout: 90_000 });
    const bootstrap = await readCurrentBootstrap(fixture.page);
    const expectedDeviceId = tokenOverride
      ? "critical-e2e-late-projector"
      : `critical-e2e-${surface}`;
    expect(bootstrap?.authenticated, `${surface} bootstrap authentication`).toBe(true);
    expect(bootstrap?.sessionKind, `${surface} bootstrap session kind`).toBe("display");
    expect(bootstrap?.device?.deviceId, `${surface} paired identity`).toBe(expectedDeviceId);
    expect(bootstrap?.device?.surfaceType, `${surface} render profile`).toBe(surface === "monitor" ? "monitor" : "projector");
    fixture.initializationMs = Date.now() - startedAt;
    return fixture;
  } catch (error) {
    const diagnostics = sanitizeValue({
      url: redact(fixture.page.url()),
      body: redact(await fixture.page.locator("body").innerText().catch(() => "unavailable")),
      fullscreen: await fixture.page.evaluate(() => Boolean(document.fullscreenElement)).catch(() => false),
      startup: await fixture.page.evaluate(() => (window as any).__worshipSyncStartupDiagnostics?.snapshot?.()).catch(() => null),
      consoleErrors: fixture.consoleErrors,
      pageErrors: fixture.pageErrors,
      failedRequests: fixture.failedRequests,
      couchHttpErrors: fixture.couchHttpErrors,
        firebaseWritePaths: fixture.firebaseWritePaths,
      blockedRequests: fixture.blockedRequests,
      firebaseRealtime: { opened: fixture.firebaseSocketOpenCount(), closed: fixture.firebaseSocketCloseCount() },
    }) as Record<string, unknown>;
    fixture.initializationFailureDiagnostics = diagnostics;
    await fixture.context.close().catch(() => undefined);
    const message = error instanceof Error ? error.message : String(error);
    const enrichedError = new Error(message) as Error & { sanitizedDiagnostics?: unknown };
    enrichedError.sanitizedDiagnostics = diagnostics;
    throw enrichedError;
  }
}

async function openSongAndSetLive(page: Page) {
  const songRow = page.locator("#service-items-list").getByRole("button", { name: "Critical E2E Song", exact: true });
  await songRow.click();
  await expect(page).toHaveURL(/#\/controller(?:$|\?)/);
  await expect(page.locator("#item-slides-container")).toBeVisible();
  const projectorSection = page.getByRole("heading", { name: /^Projector\b/ }).locator("xpath=ancestor::section[1]");
  const liveSwitch = projectorSection.getByRole("switch");
  if ((await liveSwitch.getAttribute("aria-checked")) !== "true") await liveSwitch.click();
  await expect(liveSwitch).toHaveAttribute("aria-checked", "true");
}

async function selectSlide(page: Page, index: number) {
  await page.locator(`#item-slide-${index}`).click();
}

async function expectProjectorText(page: Page, text: string) {
  const stage = page.getByTestId("display-box-transition-stage");
  const activeContent = stage.locator('[data-testid^="display-box-transition-content-"][data-lane-role="active"]');
  await expect(activeContent).toContainText(text, { timeout: 45_000 });
}

async function openPublicationPage(fixture: Fixture): Promise<{ page: Page; publication: Publication }> {
  const page = await fixture.context.newPage();
  await page.addInitScript((config) => { (window as any).__criticalPublicationConfig = config; }, { churchId, databaseName });
  await page.goto(`${baseURL}/e2e/critical/publication.html`);
  await expect.poll(() => page.locator("body").getAttribute("data-ready") ?? page.locator("body").getAttribute("data-error"), { timeout: 45_000 }).toBeTruthy();
  if (await page.locator("body").getAttribute("data-error")) throw new Error(await page.locator("#critical-publication").innerText());
  const call = <T>(operation: keyof Publication, ...args: unknown[]) =>
    page.evaluate(async ({ operation, args }) => await (window as any).__criticalPublication[operation](...args), { operation, args }) as Promise<T>;
  const publication: Publication = {
    reset: () => call("reset"),
    pull: () => call("pull"),
    prepare: () => call("prepare"),
    reserve: () => call("reserve"),
    change: (value) => call("change", value),
    publish: (sequence, saved, value) => call("publish", sequence, saved, value),
    readRTDB: () => call("readRTDB"),
    readSavedSettings: () => call("readSavedSettings"),
    readDisplayOutputs: () => call("readDisplayOutputs"),
    readPresentation: () => call("readPresentation"),
    clearRTDB: () => call("clearRTDB"),
    resetBaseline: () => call("resetBaseline"),
  };
  return { page, publication };
}

async function createPublicationObserver(fixture: Fixture) {
  const page = await fixture.context.newPage();
  await page.addInitScript((config) => { (window as any).__criticalPublicationConfig = config; }, { churchId, databaseName });
  await page.goto(`${baseURL}/e2e/critical/publication.html`);
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true", { timeout: 45_000 });
  const read = <T>(operation: string) => page.evaluate(async (name) => await (window as any).__criticalPublication[name](), operation) as Promise<T>;
  return {
    page,
    readPresentation: () => read<Record<string, unknown> | null>("readPresentation"),
    readMonitorSettings: () => read<Record<string, unknown> | null>("readRTDB"),
    readSavedSettings: () => read<Record<string, unknown>>("readSavedSettings"),
    readDisplayOutputs: () => read<Record<string, Record<string, unknown>> | null>("readDisplayOutputs"),
    resetBaseline: () => read<void>("resetBaseline"),
  };
}

async function closeFixtures(...fixtures: Array<Fixture | undefined>) {
  await Promise.all(fixtures.filter((fixture): fixture is Fixture => Boolean(fixture)).map(({ context }) => context.close()));
}

async function resetPageState(fixture: Fixture) {
  const observer = await createPublicationObserver(fixture);
  try { await observer.resetBaseline(); }
  finally { await observer.page.close(); }
}

test.beforeAll(async ({ browser }) => {
  test.setTimeout(150_000);
  const reportPath = process.env.CRITICAL_E2E_PREFLIGHT_REPORT;
  let prerequisite = "synthetic account authentication and shared fixture provisioning";
  try {
    const startedAt = Date.now();
    const controllerStarted = Date.now();
    preflightController = await prepareHuman(browser, true);
    const controllerStartupMs = Date.now() - controllerStarted;
    prerequisite = "actual paired Projector authentication and display initialization";
    const projectorStarted = Date.now();
    preflightProjector = await prepareDisplay(browser, "projector");
    const projectorStartupMs = Date.now() - projectorStarted;
    await expect.poll(() => preflightController!.firebaseSocketOpenCount(), { timeout: 15_000 }).toBeGreaterThan(0);
    await expect.poll(() => preflightProjector!.firebaseSocketOpenCount(), { timeout: 15_000 }).toBeGreaterThan(0);
    const snapshot = await preflightController.page.evaluate(() => (window as any).__worshipSyncStartupDiagnostics?.snapshot?.());
    const contentReplication = snapshot?.recentEvents?.some((event: any) => event.subsystem === "content" && event.event === "replication.finished" && event.outcome === "complete");
    const bibleReplication = snapshot?.recentEvents?.some((event: any) => event.subsystem === "bible" && event.event === "replication.finished" && event.outcome === "complete");
    expect(contentReplication, "initial content database replication").toBe(true);
    expect(bibleReplication, "initial Bible database replication").toBe(true);
    expect([...preflightController.blockedRequests, ...preflightProjector.blockedRequests], "preflight must stay on the loopback allowlist").toEqual([]);
    const details = {
      status: "passed",
      durationMs: Date.now() - startedAt,
      fixtureProvisioningMs: preflightController.fixtureProvisioningMs,
      controllerInitializationMs: controllerStartupMs,
      projectorInitializationMs: projectorStartupMs,
      churchRecognized: true,
      authenticatedOperatorRecognized: true,
      normalInitializationMode: "normal",
      contentReplication,
      bibleReplication,
      expectedOutlineVisible: true,
      expectedSongVisible: true,
      controllerFirebaseRealtimeConnected: preflightController.firebaseSocketOpenCount() > 0,
      projectorFirebaseRealtimeConnected: preflightProjector.firebaseSocketOpenCount() > 0,
      projectorIdentity: "critical-e2e-projector",
      databaseReadiness: { content: true, bible: true },
      outlineAndLibraryHydrated: true,
      controllerAccessibility: await preflightController.page.locator("body").ariaSnapshot().then(redact),
      projectorAccessibility: await preflightProjector.page.locator("body").ariaSnapshot().then(redact),
      startupSnapshot: sanitizeValue(snapshot),
    };
    preflightReport = details;
    if (reportPath) await writeFile(reportPath, JSON.stringify(details, null, 2), "utf8");
  } catch (error) {
    const details = {
      status: "failed",
      failedPrerequisite: prerequisite,
      error: redact((error as Error)?.stack || error),
      sanitizedDiagnostics: sanitizeValue((error as Error & { sanitizedDiagnostics?: unknown })?.sanitizedDiagnostics),
    };
    preflightReport = details;
    if (reportPath) await writeFile(reportPath, JSON.stringify(details, null, 2), "utf8");
    await closeFixtures(preflightController, preflightProjector);
    preflightController = undefined;
    preflightProjector = undefined;
    throw new Error(`Critical E2E preflight failed at ${prerequisite}: ${(error as Error)?.message || error}. Workflows did not execute.`);
  }
});

test.afterAll(async () => {
  await closeFixtures(preflightController, preflightProjector);
  preflightController = undefined;
  preflightProjector = undefined;
});

test.afterEach(async ({}, testInfo) => {
  const fixtureErrors = currentFixtures.flatMap(({ blockedRequests }) => blockedRequests);
  const reportDirectory = process.env.CRITICAL_E2E_REPORT_DIR;
  if (reportDirectory) {
    const safeTitle = testInfo.title.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();
    const metrics = sanitizeValue({
      testName: testInfo.title,
      testDurationMs: testInfo.duration,
      status: testInfo.status,
      fixtures: currentFixtures.map((fixture) => ({
        surface: fixture.surface,
        initializationMs: fixture.initializationMs,
        fixtureProvisioningMs: fixture.fixtureProvisioningMs,
        firebaseRealtime: { opened: fixture.firebaseSocketOpenCount(), closed: fixture.firebaseSocketCloseCount() },
      })),
    });
    await writeFile(`${reportDirectory}/${safeTitle}.metrics.json`, JSON.stringify(metrics, null, 2), "utf8");
  }
  try {
    if (testInfo.status !== testInfo.expectedStatus || fixtureErrors.length) {
      const diagnostics = await Promise.all(currentFixtures.map(async (fixture) => {
        const pageState = fixture.page.isClosed() ? null : {
          url: redact(fixture.page.url()),
          accessibility: redact(await fixture.page.locator("body").ariaSnapshot().catch(() => "unavailable")),
          startup: sanitizeValue(await fixture.page.evaluate(() => (window as any).__worshipSyncStartupDiagnostics?.snapshot?.()).catch(() => null)),
        };
        return {
          surface: fixture.surface,
          initializationFailureDiagnostics: fixture.initializationFailureDiagnostics,
          blockedRequests: fixture.blockedRequests,
          consoleErrors: fixture.consoleErrors,
          pageErrors: fixture.pageErrors,
          failedRequests: fixture.failedRequests,
          couchHttpErrors: fixture.couchHttpErrors,
          firebaseRealtime: { opened: fixture.firebaseSocketOpenCount(), closed: fixture.firebaseSocketCloseCount() },
          pageState,
        };
      }));
      const sanitized = JSON.stringify(sanitizeValue({ preflight: preflightReport, fixtures: diagnostics }), null, 2);
      await testInfo.attach("sanitized-browser-diagnostics", {
        body: Buffer.from(sanitized),
        contentType: "application/json",
      });
      if (reportDirectory) {
        const safeTitle = testInfo.title.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();
        await writeFile(`${reportDirectory}/${safeTitle}.diagnostics.json`, sanitized, "utf8");
      }
    }
  } finally {
    const preflightFixtures = new Set([preflightController, preflightProjector]);
    await closeFixtures(...currentFixtures.filter((fixture) => !preflightFixtures.has(fixture)));
  }
  expect(fixtureErrors, "unexpected external-network attempts during the workflow").toEqual([]);
});

async function navigateToDisplays(page: Page) {
  await page.goto(`${baseURL}/#/controller/displays`);
  await expect(page).toHaveURL(/#\/controller\/displays(?:$|\?)/, { timeout: 45_000 });
  await expect(page.getByRole("heading", { name: "Displays", exact: true })).toBeVisible();
  const monitorRow = page.getByRole("listitem").filter({ has: page.getByText("Monitor", { exact: true }) });
  await expect(monitorRow).toBeVisible();
  const monitorCardBounds = await monitorRow.boundingBox();
  expect(monitorCardBounds?.width ?? 0).toBeGreaterThan(0);
  expect(monitorCardBounds?.height ?? 0).toBeGreaterThan(0);
  const clockSwitch = monitorRow.getByRole("switch", { name: "Clock:" });
  const timerSwitch = monitorRow.getByRole("switch", { name: "Timer:" });
  await expect(clockSwitch).toBeVisible();
  await expect(timerSwitch).toBeVisible();
  return { monitorRow, clockSwitch, timerSwitch };
}

async function reloadHumanController(fixture: Fixture) {
  await fixture.page.reload();
  await expect(fixture.page.getByTestId("controller-outline-picker")).toContainText("Critical E2E Outline", { timeout: 90_000 });
  await expect(fixture.page.locator("#service-items-list").getByRole("button", { name: "Critical E2E Song", exact: true })).toBeVisible();
}

async function reloadDisplay(fixture: Fixture) {
  await fixture.page.reload();
  if (fixture.surface === "monitor") {
    const fullscreenGate = fixture.page.getByRole("button", { name: "Click to go Fullscreen" });
    await expect(fullscreenGate).toBeVisible({ timeout: 45_000 });
    await fullscreenGate.click();
    await expect.poll(() => fixture.page.evaluate(() => Boolean(document.fullscreenElement)), { timeout: 10_000 })
      .toBe(true);
  }
  await expect(fixture.page.getByTestId("display-box-transition-stage")).toBeVisible({ timeout: 90_000 });
}

const readProjectorInfo = (value: Record<string, unknown> | null) =>
  value?.projectorInfo as Record<string, unknown> | undefined;

async function expectPersistedSlide(observer: Awaited<ReturnType<typeof createPublicationObserver>>, slideId: string) {
  await expect.poll(async () => readProjectorInfo(await observer.readPresentation()), {
    timeout: 30_000,
    message: `Firebase projector publication acknowledges slide ${slideId}`,
  }).toMatchObject({ slide: { id: slideId } });
}

test("Journey 1: controller publishes slides to an independent projector and live-off retains the last publication", async () => {
  const controller = preflightController;
  const projector = preflightProjector;
  expect(controller, "shared preflight controller").toBeDefined();
  expect(projector, "shared preflight projector").toBeDefined();
  currentFixtures.push(controller!, projector!);

  const observer = await createPublicationObserver(controller!);
  try {
    await observer.resetBaseline();
    await Promise.all([reloadHumanController(controller!), reloadDisplay(projector!)]);
    await openSongAndSetLive(controller!.page);
    await selectSlide(controller!.page, 1);
    await expectProjectorText(projector!.page, "A verse reaches the projector");
    await expectPersistedSlide(observer, "critical-verse");

    // Preserve a clear user-action order while allowing both Firebase writes to
    // be in flight together; the final click is the unambiguous winner.
    await selectSlide(controller!.page, 0);
    await selectSlide(controller!.page, 2);
    await expectPersistedSlide(observer, "critical-chorus");
    await expectProjectorText(projector!.page, "The chorus follows on screen");
    await expect(projector!.page.getByTestId("display-box-transition-stage").locator('[data-testid^="display-box-transition-content-"][data-lane-role="active"]'))
      .not.toContainText("A verse reaches the projector");

    const beforeLiveOff = readProjectorInfo(await observer.readPresentation());
    expect(beforeLiveOff).toMatchObject({ slide: { id: "critical-chorus" } });
    const projectorSection = controller!.page.getByRole("heading", { name: /^Projector\b/ }).locator("xpath=ancestor::section[1]");
    const liveSwitch = projectorSection.getByRole("switch");
    await liveSwitch.click();
    await expect(liveSwitch).toHaveAttribute("aria-checked", "false");
    await selectSlide(controller!.page, 1);
    await expect.poll(async () => readProjectorInfo(await observer.readPresentation())).toEqual(beforeLiveOff);
    await expectProjectorText(projector!.page, "The chorus follows on screen");
    await projector!.page.reload();
    await expect(projector!.page.getByTestId("display-box-transition-stage")).toBeVisible({ timeout: 45_000 });
    await expectProjectorText(projector!.page, "The chorus follows on screen");
  } finally {
    await observer.page.close();
  }
});

test("Journey 2: two real controllers synchronize Monitor settings to independent paired screens", async ({ browser }) => {
  const controllerA = await prepareHuman(browser);
  const controllerB = await prepareHuman(browser);
  const monitor = await prepareDisplay(browser, "monitor");
  const lateMonitor = await prepareDisplay(browser, "monitor");
  const observer = await createPublicationObserver(controllerA);
  try {
    await observer.resetBaseline();
    await Promise.all([
      reloadHumanController(controllerA),
      reloadHumanController(controllerB),
      reloadDisplay(monitor),
      reloadDisplay(lateMonitor),
    ]);
    const controlsA = await navigateToDisplays(controllerA.page);
    const controlsB = await navigateToDisplays(controllerB.page);
    await expect(controlsA.clockSwitch).toHaveAttribute("aria-checked", "false");
    await expect(controlsA.timerSwitch).toHaveAttribute("aria-checked", "false");
    await expect(controlsB.clockSwitch).toHaveAttribute("aria-checked", "false");
    await expect(controlsB.timerSwitch).toHaveAttribute("aria-checked", "false");
    await expect(monitor.page.getByTestId("display-box-transition-stage")).toBeVisible();
    // Monitor's clock/timer band is rendered beside the transition stage, not
    // inside its slide lane. Query the real display output page surface.
    const monitorClock = monitor.page.getByText(/\b\d{1,2}:\d{2}\b/);
    await expect(monitorClock).toHaveCount(0);

    // Hold Controller A's real RTDB registry update after its normal local
    // state change. Controller B starts from the same stale Monitor settings
    // and changes a separate field. Releasing A's older field update must
    // preserve B's timer choice on Firebase and on both live controllers.
    controllerA.holdNextDisplayOutputWrite();
    await controlsA.clockSwitch.click();
    await expect(controlsA.clockSwitch).toHaveAttribute("aria-checked", "true");
    await expect.poll(() => controllerA.heldDisplayOutputWriteCount(), {
      timeout: 20_000,
      message: "Controller A's real displayOutputs publication is held at the Firebase WebSocket boundary",
    }).toBe(1);
    await expect.poll(() => observer.readDisplayOutputs()).toMatchObject({
      monitor: { settings: { showClock: false, showTimer: false } },
    });
    await expect(controlsB.clockSwitch).toHaveAttribute("aria-checked", "false");
    await expect(controlsB.timerSwitch).toHaveAttribute("aria-checked", "false");

    await controlsB.timerSwitch.click();
    await expect(controlsB.timerSwitch).toHaveAttribute("aria-checked", "true");
    await expect.poll(() => observer.readDisplayOutputs()).toMatchObject({
      monitor: { settings: { showClock: false, showTimer: true } },
    });
    await expect(monitorClock).toHaveCount(0);
    controllerA.releaseHeldDisplayOutputWrites();
    await expect.poll(() => observer.readDisplayOutputs()).toMatchObject({
      monitor: { settings: { showClock: true, showTimer: true, timerFontSize: 72 } },
    });
    await expect.poll(() => observer.readMonitorSettings()).toMatchObject({
      unrelatedDisplayField: { keep: true },
    });
    await expect(controlsA.clockSwitch).toHaveAttribute("aria-checked", "true", { timeout: 30_000 });
    await expect(controlsA.timerSwitch).toHaveAttribute("aria-checked", "true", { timeout: 30_000 });
    await expect(controlsB.clockSwitch).toHaveAttribute("aria-checked", "true", { timeout: 30_000 });
    await expect(controlsB.timerSwitch).toHaveAttribute("aria-checked", "true");
    await expect(monitorClock).toHaveCount(1, { timeout: 30_000 });
    await reloadDisplay(lateMonitor);
    await expect(lateMonitor.page.getByText(/\b\d{1,2}:\d{2}\b/)).toHaveCount(1, { timeout: 30_000 });
  } finally {
    controllerA.releaseHeldDisplayOutputWrites();
    await observer.page.close();
  }
});

test("Publication utility integration: a newer saved Pouch winner supersedes an older publication", async ({ browser }) => {
  const controllerA = await prepareHuman(browser);
  const controllerB = await prepareHuman(browser);
  const { publication: publicationA } = await openPublicationPage(controllerA);
  const { publication: publicationB } = await openPublicationPage(controllerB);
  await publicationA.reset();
  const savedAInitial = await publicationA.prepare();
  expect(savedAInitial).toBeDefined();
  const sequenceA = await publicationA.reserve();
  expect(sequenceA).toBeDefined();
  const savedA = await publicationA.change(90);
  expect(savedA?.settings.timerFontSize).toBe(90);

  await publicationB.pull();
  const sequenceB = await publicationB.reserve();
  expect(sequenceB).toBeGreaterThan(sequenceA!);
  const savedB = await publicationB.change(110);
  expect(savedB?.settings.timerFontSize).toBe(110);
  expect(await publicationB.publish(sequenceB!, savedB!, 110)).toBe("published");
  expect(await publicationA.publish(sequenceA!, savedA!, 90)).toBe("superseded");
  await expect.poll(() => publicationB.readRTDB()).toMatchObject({ timerFontSize: 110, showClock: false, unrelatedDisplayField: { keep: true } });
});

test("Journey 3: projector reconnects after a real RTDB socket close and a late projector joins current state", async ({ browser }) => {
  const controller = await prepareHuman(browser);
  const projector = await prepareDisplay(browser, "projector");
  const observer = await createPublicationObserver(controller);
  try {
    await observer.resetBaseline();
    await Promise.all([reloadHumanController(controller), reloadDisplay(projector)]);
    await openSongAndSetLive(controller.page);
    await selectSlide(controller.page, 1);
    await expectProjectorText(projector.page, "A verse reaches the projector");
    await expectPersistedSlide(observer, "critical-verse");

    const priorOpened = projector.firebaseSocketOpenCount();
    const priorClosed = projector.firebaseSocketCloseCount();
    await projector.disconnectFirebaseRealtime();
    await expect.poll(() => projector.firebaseSocketCloseCount(), {
      timeout: 15_000,
      message: "the projector Firebase Realtime Database WebSocket actually closed",
    }).toBeGreaterThan(priorClosed);

    await selectSlide(controller.page, 2);
    await expectPersistedSlide(observer, "critical-chorus");
    const activeLane = projector.page.getByTestId("display-box-transition-stage").locator('[data-testid^="display-box-transition-content-"][data-lane-role="active"]');
    await expect(activeLane).toContainText("A verse reaches the projector");
    await expect(activeLane).not.toContainText("The chorus follows on screen");

    projector.reconnectFirebaseRealtime();
    await expect.poll(() => projector.firebaseSocketOpenCount(), {
      timeout: 45_000,
      message: "the projector opened a new Firebase Realtime Database WebSocket after recovery",
    }).toBeGreaterThan(priorOpened);
    await expectProjectorText(projector.page, "The chorus follows on screen");
    await expect(activeLane).not.toContainText("A verse reaches the projector");

    const lateProjector = await prepareDisplay(browser, "projector", displayTokens.lateProjector);
    const lateIdentity = await readCurrentBootstrap(lateProjector.page);
    expect(lateIdentity?.authenticated).toBe(true);
    expect(lateIdentity?.device?.deviceId).toBe("critical-e2e-late-projector");
    await expectProjectorText(lateProjector.page, "The chorus follows on screen");
    await expectPersistedSlide(observer, "critical-chorus");
  } finally {
    projector.reconnectFirebaseRealtime();
    await observer.page.close();
  }
});
