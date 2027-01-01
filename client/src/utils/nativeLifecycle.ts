import { isCapacitorNative } from "./environment";

const MIN_INTERRUPTION_MS = 10_000;
const RECOVERY_DEDUPE_MS = 1_000;

/** Subscribe once per provider and recover sync after a meaningful app interruption. */
export const subscribeToNativeRecovery = (
  recover: () => void,
): (() => void) => {
  let disposed = false;
  let removeAppListener: (() => void) | undefined;
  if (isCapacitorNative()) {
    void import("@capacitor/app")
      .then(({ App }) =>
        App.addListener("appStateChange", ({ isActive }) => {
          if (!isActive) {
            wasBackgrounded = true;
            backgroundedAt = Date.now();
            return;
          }
          if (wasBackgrounded) {
            wasBackgrounded = false;
            if (navigator.onLine === false) recordOfflineState();
            recoverAfter(MIN_INTERRUPTION_MS);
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

  let wasBackgrounded = document.visibilityState === "hidden";
  let wasOffline = navigator.onLine === false;
  let backgroundedAt = wasBackgrounded ? Date.now() : null;
  let offlineAt = wasOffline ? Date.now() : null;
  let lastRecoveryAt = 0;
  const recoverAfter = (
    minimumAwayMs: number,
    since = backgroundedAt ?? offlineAt,
    bypassDedupe = false,
  ) => {
    if (navigator.onLine === false) return;
    if (since === null || Date.now() - since < minimumAwayMs) return;
    if (!bypassDedupe && Date.now() - lastRecoveryAt < RECOVERY_DEDUPE_MS) return;
    lastRecoveryAt = Date.now();
    recover();
  };
  const recordOfflineState = () => {
    if (!wasOffline) offlineAt = Date.now();
    wasOffline = true;
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      wasBackgrounded = true;
      backgroundedAt = Date.now();
      return;
    }
    if (wasBackgrounded) {
      wasBackgrounded = false;
      if (navigator.onLine === false) recordOfflineState();
      recoverAfter(MIN_INTERRUPTION_MS, backgroundedAt);
      backgroundedAt = null;
    }
  };
  const onOffline = recordOfflineState;
  const onOnline = () => {
    if (!wasOffline) return;
    wasOffline = false;
    recoverAfter(0, offlineAt, true);
    offlineAt = null;
  };
  const onPageShow = () => {
    if (wasBackgrounded) {
      wasBackgrounded = false;
      if (navigator.onLine === false) recordOfflineState();
      recoverAfter(MIN_INTERRUPTION_MS, backgroundedAt);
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
  };

  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("offline", onOffline);
  window.addEventListener("online", onOnline);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("focus", onFocus);
  return () => {
    disposed = true;
    removeAppListener?.();
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("offline", onOffline);
    window.removeEventListener("online", onOnline);
    window.removeEventListener("pagehide", onPageHide);
    window.removeEventListener("pageshow", onPageShow);
    window.removeEventListener("focus", onFocus);
  };
};
