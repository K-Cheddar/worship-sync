import { isCapacitorNative } from "./environment";

const MIN_INTERRUPTION_MS = 10_000;
const RECOVERY_DEDUPE_MS = 1_000;
const FOREGROUND_RECOVERY_GRACE_MS = 15_000;

export type NativeRecoveryEvent =
  | {
      reason: "foreground";
      interruptedAt: number;
      /** Monotonic timestamp used to require replication evidence after resume. */
      resumedAt: number;
      native: boolean;
    }
  | { reason: "connectivity"; interruptedAt: number | null };

/** Subscribe once per provider and recover sync after a meaningful app interruption. */
export const subscribeToNativeRecovery = (
  recover: (event: NativeRecoveryEvent) => void,
): (() => void) => {
  let disposed = false;
  const native = isCapacitorNative();
  let removeAppListener: (() => void) | undefined;
  let foregroundRecoveryTimeout: ReturnType<typeof setTimeout> | undefined;
  let pendingForegroundRecoveryAt: number | null = null;
  let wasBackgrounded = document.visibilityState === "hidden";
  let wasOffline = navigator.onLine === false;
  let backgroundedAt = wasBackgrounded ? Date.now() : null;
  let offlineAt = wasOffline ? Date.now() : null;
  let lastRecoveryAt = 0;

  const cancelForegroundRecovery = () => {
    if (foregroundRecoveryTimeout !== undefined) {
      clearTimeout(foregroundRecoveryTimeout);
      foregroundRecoveryTimeout = undefined;
    }
  };
  const dispatchRecovery = (event: NativeRecoveryEvent, bypassDedupe = false) => {
    if (disposed || navigator.onLine === false) return;
    if (!bypassDedupe && Date.now() - lastRecoveryAt < RECOVERY_DEDUPE_MS) return;
    lastRecoveryAt = Date.now();
    cancelForegroundRecovery();
    pendingForegroundRecoveryAt = null;
    recover(event);
  };
  const scheduleForegroundRecovery = (interruptedAt: number) => {
    pendingForegroundRecoveryAt ??= interruptedAt;
    const recoveryInterruptedAt = pendingForegroundRecoveryAt;
    const resumedAt = performance.now();
    if (!native) {
      dispatchRecovery({
        reason: "foreground",
        interruptedAt: recoveryInterruptedAt,
        resumedAt,
        native: false,
      });
      return;
    }
    cancelForegroundRecovery();
    foregroundRecoveryTimeout = setTimeout(() => {
      foregroundRecoveryTimeout = undefined;
      if (wasBackgrounded) return;
      dispatchRecovery({
        reason: "foreground",
        interruptedAt: recoveryInterruptedAt,
        resumedAt,
        native: true,
      });
    }, FOREGROUND_RECOVERY_GRACE_MS);
  };

  const recordOfflineState = () => {
    if (!wasOffline) offlineAt = Date.now();
    wasOffline = true;
  };
  const recoverAfter = (
    minimumAwayMs: number,
    since: number | null,
    reason: NativeRecoveryEvent["reason"],
    bypassDedupe = false,
  ) => {
    if (navigator.onLine === false) return;
    if (reason === "foreground") {
      if (since !== null && Date.now() - since >= minimumAwayMs) {
        pendingForegroundRecoveryAt ??= since;
      }
      if (pendingForegroundRecoveryAt !== null) {
        scheduleForegroundRecovery(pendingForegroundRecoveryAt);
      }
      return;
    }
    if (since === null || Date.now() - since < minimumAwayMs) return;
    dispatchRecovery({ reason, interruptedAt: since }, bypassDedupe);
  };

  if (native) {
    void import("@capacitor/app")
      .then(({ App }) =>
        App.addListener("appStateChange", ({ isActive }) => {
          if (!isActive) {
            wasBackgrounded = true;
            backgroundedAt = Date.now();
            cancelForegroundRecovery();
            return;
          }
          if (wasBackgrounded) {
            wasBackgrounded = false;
            if (navigator.onLine === false) recordOfflineState();
            recoverAfter(
              MIN_INTERRUPTION_MS,
              backgroundedAt,
              "foreground",
            );
            backgroundedAt = null;
          }
        }),
      )
      .then((handle) => {
        if (disposed) void handle.remove();
        else removeAppListener = () => void handle.remove();
      })
      .catch((error: unknown) => {
        // Visibility and connectivity listeners below remain a safe fallback.
        console.warn("Could not register the native app lifecycle listener.", error);
      });
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      wasBackgrounded = true;
      backgroundedAt = Date.now();
      cancelForegroundRecovery();
      return;
    }
    if (wasBackgrounded) {
      wasBackgrounded = false;
      if (navigator.onLine === false) recordOfflineState();
      recoverAfter(MIN_INTERRUPTION_MS, backgroundedAt, "foreground");
      backgroundedAt = null;
    }
  };
  const onOffline = recordOfflineState;
  const onOnline = () => {
    if (!wasOffline) return;
    wasOffline = false;
    cancelForegroundRecovery();
    recoverAfter(0, offlineAt, "connectivity", true);
    offlineAt = null;
  };
  const onPageShow = () => {
    if (wasBackgrounded) {
      wasBackgrounded = false;
      if (navigator.onLine === false) recordOfflineState();
      recoverAfter(MIN_INTERRUPTION_MS, backgroundedAt, "foreground");
      backgroundedAt = null;
    }
  };
  const onFocus = () => {
    if (document.visibilityState === "visible") onPageShow();
  };
  const onPageHide = () => {
    if (wasBackgrounded) return;
    wasBackgrounded = true;
    backgroundedAt = Date.now();
    cancelForegroundRecovery();
  };

  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("offline", onOffline);
  window.addEventListener("online", onOnline);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("focus", onFocus);
  return () => {
    disposed = true;
    cancelForegroundRecovery();
    removeAppListener?.();
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("offline", onOffline);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", onPageShow);
    window.removeEventListener("focus", onFocus);
  };
};
