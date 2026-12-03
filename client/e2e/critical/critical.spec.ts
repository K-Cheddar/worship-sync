import { randomUUID } from "node:crypto";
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
const displayToken = process.env.CRITICAL_E2E_DISPLAY_TOKEN || "";

type Fixture = { context: BrowserContext; page: Page; blockedRequests: string[] };
type Publication = {
  reset(): Promise<void>;
  pull(): Promise<void>;
  prepare(): Promise<{ settings: Record<string, unknown>; documentId?: string; revision?: string } | undefined>;
  reserve(): Promise<number | undefined>;
  change(value: number): Promise<{ settings: Record<string, unknown>; documentId?: string; revision?: string } | undefined>;
  publish(sequence: number, saved: { settings: Record<string, unknown>; documentId?: string; revision?: string }, value: number): Promise<string>;
  readRTDB(): Promise<Record<string, unknown> | null>;
  readPresentation(): Promise<Record<string, unknown> | null>;
  clearRTDB(): Promise<void>;
};

test.beforeEach(() => {
  if (!process.env.CRITICAL_E2E_BASE_URL || !process.env.CRITICAL_E2E_FIXTURE_SECRET || !process.env.CRITICAL_E2E_EMAIL || !process.env.CRITICAL_E2E_PASSWORD || !process.env.CRITICAL_E2E_DISPLAY_TOKEN) {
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

async function createContext(browser: Browser, kind: "human" | "display"): Promise<Fixture> {
  const context = await browser.newContext({ serviceWorkers: "block" });
  const blockedRequests: string[] = [];
  await context.route("**/*", async (route) => {
    const url = route.request().url();
    if (!isAllowedURL(url)) {
      blockedRequests.push(new URL(url).origin);
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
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
    socket.connectToServer();
  });
  await context.addInitScript(({ mode, token }) => {
    if (mode) sessionStorage.setItem("worshipsync.startup-diagnostics.mode", mode);
    if (token) localStorage.setItem("worshipsync_display_token", token);
  }, { mode: kind === "human" ? "content-only" : "skip-databases", token: kind === "display" ? displayToken : "" });
  const page = await context.newPage();
  return { context, page, blockedRequests };
}

async function prepareHuman(browser: Browser): Promise<Fixture> {
  const fixture = await createContext(browser, "human");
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
  });
  await fixture.page.goto(`${baseURL}/e2e/critical/seed.html`);
  await expect.poll(() => fixture.page.locator("body").getAttribute("data-ready") ?? fixture.page.locator("body").getAttribute("data-error"), { timeout: 45_000 }).toBeTruthy();
  if (await fixture.page.locator("body").getAttribute("data-error")) {
    throw new Error(await fixture.page.locator("#critical-fixture").innerText());
  }
  await fixture.page.goto(`${baseURL}/#/controller`);
  await expect(fixture.page).toHaveURL(/#\/controller(?:$|\?)/, { timeout: 45_000 });
  await expect(fixture.page.getByTestId("controller-outline-picker")).toContainText("Critical E2E Outline", { timeout: 90_000 });
  await expect(fixture.page.locator("#service-items-list").getByRole("button", { name: "Critical E2E Song", exact: true })).toBeVisible();
  return fixture;
}

async function prepareDisplay(browser: Browser): Promise<Fixture> {
  const fixture = await createContext(browser, "display");
  await fixture.page.goto(`${baseURL}/#/projector-full`);
  await expect(fixture.page).toHaveURL(/#\/projector-full(?:$|\?)/, { timeout: 45_000 });
  await expect(fixture.page.getByTestId("display-box-transition-stage")).toBeVisible({ timeout: 90_000 });
  return fixture;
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
  await expect(stage.locator('[data-lane-role="active"]')).toContainText(text, { timeout: 45_000 });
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
    readPresentation: () => call("readPresentation"),
    clearRTDB: () => call("clearRTDB"),
  };
  return { page, publication };
}

async function readPresentation(fixture: Fixture) {
  const page = await fixture.context.newPage();
  await page.addInitScript((config) => { (window as any).__criticalPublicationConfig = config; }, { churchId, databaseName });
  await page.goto(`${baseURL}/e2e/critical/publication.html`);
  await expect(page.locator("body")).toHaveAttribute("data-ready", "true", { timeout: 45_000 });
  const result = await page.evaluate(() => (window as any).__criticalPublication.readPresentation());
  await page.close();
  return result as Record<string, unknown> | null;
}

async function assertNoUnexpectedEgress(...fixtures: Fixture[]) {
  const unexpected = fixtures.flatMap(({ blockedRequests }) => blockedRequests);
  expect(unexpected, "attempted requests outside the loopback allowlist").toEqual([]);
}

async function closeFixtures(...fixtures: Array<Fixture | undefined>) {
  await Promise.all(fixtures.filter((fixture): fixture is Fixture => Boolean(fixture)).map(({ context }) => context.close()));
}

test("Journey 1: controller publishes slides to an independent projector; live-off retains persisted state", async ({ browser }) => {
  let controller: Fixture | undefined;
  let projector: Fixture | undefined;
  try {
    controller = await prepareHuman(browser);
    projector = await prepareDisplay(browser);
    await openSongAndSetLive(controller.page);
    await selectSlide(controller.page, 1);
    await expectProjectorText(projector.page, "A verse reaches the projector");
    const firstTransition = controller.page.locator("#item-slide-0").click();
    await selectSlide(controller.page, 2);
    await firstTransition;
    await expectProjectorText(projector.page, "The chorus follows on screen");

    const beforeLiveOff = await readPresentation(controller);
    expect(beforeLiveOff).not.toBeNull();
    expect(JSON.stringify(beforeLiveOff)).toContain("The chorus follows on screen");
    const projectorSection = controller.page.getByRole("heading", { name: /^Projector\b/ }).locator("xpath=ancestor::section[1]");
    await projectorSection.getByRole("switch").click();
    await expect(projectorSection.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    await selectSlide(controller.page, 1);
    expect(await readPresentation(controller)).toEqual(beforeLiveOff);
    await expectProjectorText(projector.page, "The chorus follows on screen");
    await projector.page.reload();
    await expect(projector.page.getByTestId("display-box-transition-stage")).toBeVisible({ timeout: 45_000 });
    await expectProjectorText(projector.page, "The chorus follows on screen");
    await assertNoUnexpectedEgress(controller, projector);
  } finally {
    await closeFixtures(controller, projector);
  }
});

test("Journey 2: a later controller publication supersedes the older saved Pouch winner", async ({ browser }) => {
  let controllerA: Fixture | undefined;
  let controllerB: Fixture | undefined;
  try {
    controllerA = await prepareHuman(browser);
    controllerB = await prepareHuman(browser);
    await controllerA.page.close();
    await controllerB.page.close();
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
    await publicationB.clearRTDB();
    await assertNoUnexpectedEgress(controllerA, controllerB);
  } finally {
    await closeFixtures(controllerA, controllerB);
  }
});

test("Journey 3: projector reconnects to controller publication and a late display joins current state", async ({ browser }) => {
  let controller: Fixture | undefined;
  let projector: Fixture | undefined;
  let lateDisplay: Fixture | undefined;
  try {
    controller = await prepareHuman(browser);
    projector = await prepareDisplay(browser);
    await openSongAndSetLive(controller.page);
    await projector.context.setOffline(true);
    await selectSlide(controller.page, 2);
    const persisted = await readPresentation(controller);
    expect(JSON.stringify(persisted)).toContain("The chorus follows on screen");
    await projector.context.setOffline(false);
    await expectProjectorText(projector.page, "The chorus follows on screen");

    lateDisplay = await prepareDisplay(browser);
    await expectProjectorText(lateDisplay.page, "The chorus follows on screen");
    await assertNoUnexpectedEgress(controller, projector, lateDisplay);
  } finally {
    if (projector) await projector.context.setOffline(false).catch(() => undefined);
    await closeFixtures(controller, projector, lateDisplay);
  }
});
