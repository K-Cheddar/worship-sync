export interface QuitControllerWindow {
  isDestroyed: () => boolean;
  close: () => void;
}

export interface BeforeQuitEvent {
  preventDefault: () => void;
}

export const createAppShutdownLifecycle = (options: {
  getControllerWindow: () => QuitControllerWindow | null;
  hasVideoDownloader: () => boolean;
  shutdownVideoDownloader: () => Promise<void>;
  requestAppQuit: () => void;
  onShutdownCommitted: () => void;
  onShutdownError?: (error: unknown) => void;
}) => {
  let shutdownCommitted = false;
  let controllerCloseRequested = false;
  let controllerConfirmationPending = false;
  let videoDownloaderShutdownPending = false;
  let videoDownloaderShutdownComplete = false;

  const commitShutdown = () => {
    if (shutdownCommitted) return;
    shutdownCommitted = true;
    controllerCloseRequested = false;
    options.onShutdownCommitted();
  };

  const handleBeforeQuit = (event: BeforeQuitEvent) => {
    if (!shutdownCommitted) {
      const controller = options.getControllerWindow();
      if (controller && !controller.isDestroyed()) {
        event.preventDefault();
        if (!controllerCloseRequested) {
          controllerCloseRequested = true;
          controller.close();
        }
        return;
      }
      commitShutdown();
    }

    if (
      !options.hasVideoDownloader() ||
      videoDownloaderShutdownComplete
    ) {
      return;
    }

    event.preventDefault();
    if (videoDownloaderShutdownPending) return;
    videoDownloaderShutdownPending = true;
    void Promise.resolve()
      .then(options.shutdownVideoDownloader)
      .catch((error: unknown) => options.onShutdownError?.(error))
      .finally(() => {
        videoDownloaderShutdownPending = false;
        videoDownloaderShutdownComplete = true;
        options.requestAppQuit();
      });
  };

  const confirmControllerClose = async (
    confirmClose: () => Promise<boolean>,
  ): Promise<boolean> => {
    if (shutdownCommitted) return true;
    if (controllerConfirmationPending) return false;
    controllerConfirmationPending = true;
    controllerCloseRequested = false;

    let accepted = false;
    try {
      accepted = await confirmClose();
    } catch {
      accepted = false;
    } finally {
      controllerConfirmationPending = false;
    }
    if (!accepted) return false;

    commitShutdown();
    return true;
  };

  const commitControllerClose = () => {
    commitShutdown();
    return true;
  };

  return {
    handleBeforeQuit,
    confirmControllerClose,
    commitControllerClose,
    isShutdownCommitted: () => shutdownCommitted,
    isVideoDownloaderShutdownPending: () => videoDownloaderShutdownPending,
  };
};
