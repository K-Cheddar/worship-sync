import { createAppShutdownLifecycle } from "./appShutdownLifecycle";
import { scheduleOwnedWindowRestoration } from "./windowRestoration";

describe("app shutdown decision lifecycle", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("keeps the application operational when an explicit quit is cancelled", async () => {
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
    const requestAppQuit = jest.fn();
    const lifecycle = createAppShutdownLifecycle({
      getControllerWindow: () => controller,
      hasVideoDownloader: () => true,
      shutdownVideoDownloader,
      requestAppQuit,
      onControllerCloseCommitted: () => {
        appClosing = true;
        cancelRestoration();
      },
    });
    const preventDefault = jest.fn();

    lifecycle.handleBeforeQuit({ preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(controller.close).toHaveBeenCalledTimes(1);
    expect(lifecycle.isControllerCloseCommitted()).toBe(false);

    await expect(
      lifecycle.confirmControllerClose(async () => false),
    ).resolves.toBe(false);
    expect(lifecycle.isControllerCloseCommitted()).toBe(false);
    expect(appClosing).toBe(false);
    expect(shutdownVideoDownloader).not.toHaveBeenCalled();
    expect(requestAppQuit).not.toHaveBeenCalled();

    // A cancelled quit leaves scheduled startup restoration intact.
    jest.advanceTimersByTime(500);
    expect(restore).toHaveBeenCalledWith(controller);
    lifecycle.handleBeforeQuit({ preventDefault: jest.fn() });
    expect(controller.close).toHaveBeenCalledTimes(2);
    await expect(
      lifecycle.confirmControllerClose(async () => false),
    ).resolves.toBe(false);
    expect(requestAppQuit).not.toHaveBeenCalled();
  });

  it("resets controller state after closing and confirms a later transfer close", async () => {
    const firstController = { isDestroyed: () => false, close: jest.fn() };
    const reopenedController = { isDestroyed: () => false, close: jest.fn() };
    let currentController: typeof firstController | typeof reopenedController | null = firstController;
    let appClosing = false;
    const shutdownVideoDownloader = jest.fn().mockResolvedValue(undefined);
    const requestAppQuit = jest.fn();
    const onControllerCloseCommitted = jest.fn(() => {
      appClosing = true;
    });
    const lifecycle = createAppShutdownLifecycle({
      getControllerWindow: () => currentController,
      hasVideoDownloader: () => true,
      shutdownVideoDownloader,
      requestAppQuit,
      onControllerCloseCommitted,
    });

    // A normal controller close on macOS is a window lifecycle event only.
    expect(lifecycle.commitControllerClose()).toBe(true);
    currentController = null;
    lifecycle.controllerDidClose();
    expect(lifecycle.isControllerCloseCommitted()).toBe(false);
    expect(shutdownVideoDownloader).not.toHaveBeenCalled();
    expect(requestAppQuit).not.toHaveBeenCalled();

    // activate/createWindow starts a fresh controller lifecycle.
    currentController = reopenedController;
    appClosing = false;
    await expect(
      lifecycle.confirmControllerClose(async () => false),
    ).resolves.toBe(false);
    expect(lifecycle.isControllerCloseCommitted()).toBe(false);
    expect(appClosing).toBe(false);

    // A subsequent in-progress transfer must ask again and can be approved.
    await expect(
      lifecycle.confirmControllerClose(async () => true),
    ).resolves.toBe(true);
    expect(onControllerCloseCommitted).toHaveBeenCalledTimes(2);
    expect(lifecycle.isControllerCloseCommitted()).toBe(true);
  });

  it("resumes an approved explicit quit and shuts down the downloader once", async () => {
    const controller = { isDestroyed: () => false, close: jest.fn() };
    let currentController: typeof controller | null = controller;
    let finishDownloaderShutdown = () => undefined;
    const shutdownVideoDownloader = jest.fn(
      () => new Promise<void>((resolve) => {
        finishDownloaderShutdown = resolve;
      }),
    );
    const requestAppQuit = jest.fn();
    const lifecycle = createAppShutdownLifecycle({
      getControllerWindow: () => currentController,
      hasVideoDownloader: () => true,
      shutdownVideoDownloader,
      requestAppQuit,
      onControllerCloseCommitted: jest.fn(),
    });
    const firstQuitPreventDefault = jest.fn();

    lifecycle.handleBeforeQuit({ preventDefault: firstQuitPreventDefault });
    expect(firstQuitPreventDefault).toHaveBeenCalledTimes(1);
    expect(controller.close).toHaveBeenCalledTimes(1);

    await expect(
      lifecycle.confirmControllerClose(async () => true),
    ).resolves.toBe(true);
    currentController = null;
    lifecycle.controllerDidClose();
    expect(requestAppQuit).toHaveBeenCalledTimes(1);

    // The resumed quit waits for the downloader, then asks Electron to quit again.
    const downloaderQuitPreventDefault = jest.fn();
    lifecycle.handleBeforeQuit({ preventDefault: downloaderQuitPreventDefault });
    expect(downloaderQuitPreventDefault).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(0);
    expect(shutdownVideoDownloader).toHaveBeenCalledTimes(1);
    expect(lifecycle.isVideoDownloaderShutdownPending()).toBe(true);

    finishDownloaderShutdown();
    await jest.advanceTimersByTimeAsync(0);
    expect(requestAppQuit).toHaveBeenCalledTimes(2);
    expect(lifecycle.isVideoDownloaderShutdownPending()).toBe(false);

    const finalQuitPreventDefault = jest.fn();
    lifecycle.handleBeforeQuit({ preventDefault: finalQuitPreventDefault });
    expect(finalQuitPreventDefault).not.toHaveBeenCalled();
    expect(shutdownVideoDownloader).toHaveBeenCalledTimes(1);
  });

  it("shuts down after Windows closes its last controller window", async () => {
    let currentController: { isDestroyed: () => boolean; close: () => void } | null = {
      isDestroyed: () => false,
      close: jest.fn(),
    };
    const shutdownVideoDownloader = jest.fn().mockResolvedValue(undefined);
    const requestAppQuit = jest.fn();
    const lifecycle = createAppShutdownLifecycle({
      getControllerWindow: () => currentController,
      hasVideoDownloader: () => true,
      shutdownVideoDownloader,
      requestAppQuit,
      onControllerCloseCommitted: jest.fn(),
    });

    expect(lifecycle.commitControllerClose()).toBe(true);
    currentController = null;
    lifecycle.controllerDidClose();
    // On Windows, window-all-closed invokes app.quit after the controller closes.
    const preventDefault = jest.fn();
    lifecycle.handleBeforeQuit({ preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(0);
    expect(shutdownVideoDownloader).toHaveBeenCalledTimes(1);
    expect(requestAppQuit).toHaveBeenCalledTimes(1);
    const finalQuitPreventDefault = jest.fn();
    lifecycle.handleBeforeQuit({ preventDefault: finalQuitPreventDefault });
    expect(finalQuitPreventDefault).not.toHaveBeenCalled();
  });
});
