import { isCapacitorNative } from "./environment";

/** Subscribe once per owner and reconnect sync after a native pause or outage. */
export const subscribeToNativeRecovery = (
  recover: () => void,
): (() => void) => {
  if (!isCapacitorNative()) return () => undefined;

  let disposed = false;
  let removeAppListener: (() => void) | undefined;
  void import("@capacitor/app")
    .then(({ App }) =>
      App.addListener("appStateChange", ({ isActive }) => {
        if (isActive) recover();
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

  let wasBackgrounded = document.visibilityState === "hidden";
  let wasOffline = navigator.onLine === false;
  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") {
      wasBackgrounded = true;
      return;
    }
    if (wasBackgrounded) {
      wasBackgrounded = false;
      recover();
    }
  };
  const onOffline = () => {
    wasOffline = true;
  };
  const onOnline = () => {
    if (!wasOffline) return;
    wasOffline = false;
    recover();
  };

  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("offline", onOffline);
  window.addEventListener("online", onOnline);
  return () => {
    disposed = true;
    removeAppListener?.();
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("offline", onOffline);
    window.removeEventListener("online", onOnline);
  };
};
