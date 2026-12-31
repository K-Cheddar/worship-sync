import { useCallback, useEffect, useState } from "react";
import { isStandaloneDisplayMode } from "../utils/platform";

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

/**
 * Survives SPA route changes: Chromium fires `beforeinstallprompt` at most once per
 * page load; if we only kept the event in component state, leaving Home would drop it
 * and the option would not return when navigating back without a full reload.
 */
let cachedBeforeInstallPrompt: BeforeInstallPromptEvent | null = null;

/** Safari < 14 use addListener/removeListener; modern browsers use addEventListener. */
const subscribeMediaQueryChange = (
  mq: MediaQueryList,
  onChange: () => void,
): (() => void) => {
  if (typeof mq.addEventListener === "function") {
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }
  if (typeof mq.addListener === "function") {
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }
  return () => {};
};

/**
 * Captures Chromium's beforeinstallprompt for adding the site as an installed PWA.
 * iOS Safari does not fire this event; users add to the home screen from the share menu.
 */
export const usePwaInstallPrompt = (enabled = true) => {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(() => cachedBeforeInstallPrompt);
  const [isStandalone, setIsStandalone] = useState(isStandaloneDisplayMode);

  useEffect(() => {
    if (!enabled) return undefined;
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      const event = e as BeforeInstallPromptEvent;
      cachedBeforeInstallPrompt = event;
      setDeferredPrompt(event);
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    if (cachedBeforeInstallPrompt) {
      setDeferredPrompt(cachedBeforeInstallPrompt);
    }
    return () =>
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
  }, [enabled]);

  useEffect(() => {
    if (!enabled || typeof window.matchMedia !== "function") return undefined;
    const mq = window.matchMedia("(display-mode: standalone)");
    const onChange = () => setIsStandalone(isStandaloneDisplayMode());
    return subscribeMediaQueryChange(mq, onChange);
  }, [enabled]);

  const installPwa = useCallback(async () => {
    if (!enabled) return;
    const prompt = cachedBeforeInstallPrompt;
    if (!prompt) return;
    await prompt.prompt();
    await prompt.userChoice;
    cachedBeforeInstallPrompt = null;
    setDeferredPrompt(null);
  }, [enabled]);

  const canShowInstall = enabled && !isStandalone && deferredPrompt !== null;

  return { canShowInstall, installPwa, isStandalone };
};
