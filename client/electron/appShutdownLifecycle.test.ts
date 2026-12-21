import { createAppShutdownLifecycle } from "./appShutdownLifecycle";
import { scheduleOwnedWindowRestoration } from "./windowRestoration";

describe("app shutdown decision lifecycle", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("keeps display operations and pending restoration available when quit is cancelled", async () => {
    const controller = { isDestroyed: () => false, close: jest.fn() };
    const restore = jest.fn();
    let appClosing = false;
    const cancelRestoration = scheduleOwnedWindowRestoration(
      controller,
      (owner) => owner === controller,
      () => appClosing,
      restore,
    );
    const shutdownVideoDownloader = jest.fn().mockResolvedValue(undefined);
    const lifecycle = createAppShutdownLifecycle({
      getControllerWindow: () => controller,
      hasVideoDownloader: () => true,
      shutdownVideoDownloader,
      requestAppQuit: jest.fn(),
      onShutdownCommitted: () => {
        appClosing = true;
        cancelRestoration();
      },
    });
    const preventDefault = jest.fn();

    lifecycle.handleBeforeQuit({ preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(controller.close).toHaveBeenCalledTimes(1);
    expect(lifecycle.isShutdownCommitted()).toBe(false);

    await expect(
      lifecycle.confirmControllerClose(async () => false),
    ).resolves.toBe(false);
    expect(lifecycle.isShutdownCommitted()).toBe(false);
    expect(appClosing).toBe(false);
    expect(shutdownVideoDownloader).not.toHaveBeenCalled();

    // A cancelled quit leaves scheduled startup restoration intact.
    jest.advanceTimersByTime(500);
    expect(restore).toHaveBeenCalledWith(controller);
    lifecycle.handleBeforeQuit({ preventDefault });
    expect(controller.close).toHaveBeenCalledTimes(2);
  });

  it("commits only after approval and shuts down the downloader once", async () => {
    const controller = { isDestroyed: () => false, close: jest.fn() };
    const restore = jest.fn();
    let appClosing = false;
    let currentController: typeof controller | null = controller;
    let cancelRestoration = () => undefined;
    const shutdownVideoDownloader = jest.fn(
      () => new Promise<void>((resolve) => {
        finishDownloaderShutdown = resolve;
      }),
    );
    let finishDownloaderShutdown = () => undefined;
    const requestAppQuit = jest.fn();
    const lifecycle = createAppShutdownLifecycle({
      getControllerWindow: () => currentController,
      hasVideoDownloader: () => true,
      shutdownVideoDownloader,
      requestAppQuit,
      onShutdownCommitted: () => {
        appClosing = true;
        cancelRestoration();
      },
    });
    cancelRestoration = scheduleOwnedWindowRestoration(
      controller,
      () => currentController === controller,
      () => appClosing,
      restore,
    );

    lifecycle.handleBeforeQuit({ preventDefault: jest.fn() });
    await expect(
      lifecycle.confirmControllerClose(async () => true),
    ).resolves.toBe(true);
    expect(lifecycle.isShutdownCommitted()).toBe(true);
    expect(appClosing).toBe(true);

    currentController = null;
    const preventDefault = jest.fn();
    lifecycle.handleBeforeQuit({ preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(0);
    expect(shutdownVideoDownloader).toHaveBeenCalledTimes(1);
    expect(lifecycle.isVideoDownloaderShutdownPending()).toBe(true);

    finishDownloaderShutdown();
    await jest.advanceTimersByTimeAsync(0);
    expect(requestAppQuit).toHaveBeenCalledTimes(1);
    expect(lifecycle.isVideoDownloaderShutdownPending()).toBe(false);

    const finalQuitPreventDefault = jest.fn();
    lifecycle.handleBeforeQuit({ preventDefault: finalQuitPreventDefault });
    expect(finalQuitPreventDefault).not.toHaveBeenCalled();
    jest.advanceTimersByTime(500);
    expect(restore).not.toHaveBeenCalled();
  });
});
