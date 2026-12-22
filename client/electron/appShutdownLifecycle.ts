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
  onControllerCloseCommitted: () => void;
  onShutdownError?: (error: unknown) => void;
}) => {
  let controllerCloseRequested = false;
  let controllerCloseCommitted = false;
  let controllerConfirmationPending = false;
  let explicitQuitRequested = false;
  let videoDownloaderShutdownPending = false;
  let videoDownloaderShutdownComplete = false;

  const commitControllerClose = () => {
    if (controllerCloseCommitted) return true;
    controllerCloseCommitted = true;
    controllerCloseRequested = false;
    options.onControllerCloseCommitted();
    return true;
  };

  const handleBeforeQuit = (event: BeforeQuitEvent) => {
    explicitQuitRequested = true;
    const controller = options.getControllerWindow();
    if (controller && !controller.isDestroyed()) {
      event.preventDefault();
      if (
        !controllerCloseRequested &&
        !controllerCloseCommitted &&
        !controllerConfirmationPending
      ) {
        controllerCloseRequested = true;
        controller.close();
      }
      return;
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
    if (controllerCloseCommitted) return true;
    if (controllerConfirmationPending) return false;
    controllerConfirmationPending = true;

    let accepted = false;
    try {
      accepted = await confirmClose();
    } catch {
      accepted = false;
    } finally {
      controllerConfirmationPending = false;
    }
    if (!accepted) {
      controllerCloseRequested = false;
      explicitQuitRequested = false;
      return false;
    }

    return commitControllerClose();
  };

  const controllerDidClose = () => {
    const shouldResumeQuit = explicitQuitRequested;
    explicitQuitRequested = false;
    controllerCloseRequested = false;
    controllerCloseCommitted = false;
    controllerConfirmationPending = false;
    if (shouldResumeQuit) options.requestAppQuit();
  };

  return {
    handleBeforeQuit,
    confirmControllerClose,
    commitControllerClose,
    controllerDidClose,
    isControllerCloseCommitted: () => controllerCloseCommitted,
    isVideoDownloaderShutdownPending: () => videoDownloaderShutdownPending,
  };
};
