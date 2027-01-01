import { expect, test } from "./fixtures";
import { installControllerRuntime } from "./controllerRuntime";
import { openHome } from "./smokeNavigation";
import { requirePresentationControllerHomeLink } from "./controllerTestData";

test("keeps empty-database sync running while navigating away from and back to a controller", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });

  const context = page.context();
  await installControllerRuntime(context);

  const changesPaths: string[] = [];
  let signalFirstChangesRequest: () => void = () => undefined;
  const firstChangesRequest = new Promise<void>((resolve) => {
    signalFirstChangesRequest = resolve;
  });
  let releaseSync: () => void = () => undefined;
  const syncGate = new Promise<void>((resolve) => {
    releaseSync = resolve;
  });

  await context.route(/\/_changes(?:[?#]|$)/, async (route) => {
    changesPaths.push(new URL(route.request().url()).pathname);
    signalFirstChangesRequest();
    await syncGate;
    await route.fallback();
  });

  try {
    const auth = await openHome(page);
    if (auth.controllerAccess !== "full") {
      throw new Error("The initial-sync regression requires a full controller account to verify both Outline and Media.");
    }
    await firstChangesRequest;
    await expect.poll(() => page.evaluate(() => Boolean(
      (window as any).__controllerE2E?.database?.(),
    ))).toBe(true);

    const databaseName = await page.evaluate(() => (window as any).__controllerE2E.database().name as string);
    const localInfo = await page.evaluate(async () => (window as any).__controllerE2E.database().info());
    expect(localInfo.doc_count).toBe(0);
    const changesForContentDatabase = () => changesPaths.filter((path) =>
      path.endsWith(`/${encodeURIComponent(databaseName)}/_changes`),
    ).length;
    await expect.poll(changesForContentDatabase).toBeGreaterThan(0);

    const controllerLink = await requirePresentationControllerHomeLink(page, auth);
    await controllerLink.click();
    await expect(page).toHaveURL(/#\/controller(?:\/|$)/);
    await expect(page.getByTestId("controller-loading-overlay")).toBeVisible();
    await expect(page.getByRole("progressbar", { name: "Church content sync progress" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Open menu" })).toBeEnabled();

    const outlineNavigation = page
      .getByTestId("controller-mobile-panel-navigation")
      .getByRole("button", { name: /Outline panel/ });
    const mediaNavigation = page
      .getByTestId("controller-mobile-panel-navigation")
      .getByRole("button", { name: /Media panel/ });
    await expect(outlineNavigation).toBeDisabled();
    await expect(mediaNavigation).toBeDisabled();
    const progressBeforeLeaving = await page
      .getByRole("progressbar", { name: "Church content sync progress" })
      .getAttribute("aria-valuenow");
    const requestsBeforeLeaving = changesForContentDatabase();

    await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("menuitem", { name: "Home", exact: true }).click();
    await expect(page).toHaveURL(/#\/home$/);
    await expect(page.getByTestId("controller-loading-overlay")).toHaveCount(0);

    const returnControllerLink = await requirePresentationControllerHomeLink(page, auth);
    await returnControllerLink.click();
    await expect(page).toHaveURL(/#\/controller(?:\/|$)/);
    await expect(page.getByTestId("controller-loading-overlay")).toBeVisible();
    const progressAfterReturning = await page
      .getByRole("progressbar", { name: "Church content sync progress" })
      .getAttribute("aria-valuenow");
    expect(changesForContentDatabase()).toBe(requestsBeforeLeaving);
    if (progressBeforeLeaving !== null && progressAfterReturning !== null) {
      expect(Number(progressAfterReturning)).toBeGreaterThanOrEqual(Number(progressBeforeLeaving));
    }
    expect(await page.evaluate(() => (window as any).__controllerE2E.database().name as string))
      .toBe(databaseName);

    releaseSync();
    await expect(page.getByTestId("controller-loading-overlay")).toBeHidden({ timeout: 90_000 });
    await expect(outlineNavigation).toBeEnabled();
    await expect(mediaNavigation).toBeEnabled();
    await expect.poll(() => page.evaluate(() =>
      (window as any).__controllerE2E.initialReplicationComplete(),
    )).toBe(true);
  } finally {
    releaseSync();
  }
});
