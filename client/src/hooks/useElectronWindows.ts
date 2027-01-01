import { useState, useEffect, useCallback, useRef } from "react";
import type {
  Display,
  WindowPlacementResult,
  WindowStatesInfo,
  WindowType,
} from "../types/electron";

export type DisplayDiscoveryStatus = "loading" | "ready" | "error";

export const useElectronWindows = () => {
  // The preload bridge is installed before the renderer starts. Its presence
  // is the synchronous runtime signal, so a delayed or failed IPC probe cannot
  // route an Electron menu into browser-style direct launch behavior.
  const isElectron = Boolean(window.electronAPI);
  const [displays, setDisplays] = useState<Display[]>([]);
  const [displayDiscoveryStatus, setDisplayDiscoveryStatus] =
    useState<DisplayDiscoveryStatus>(() =>
      window.electronAPI ? "loading" : "ready",
    );
  const [windowStates, setWindowStates] = useState<WindowStatesInfo | null>(
    null,
  );
  const displayRequestRef = useRef(0);
  const windowStateRequestRef = useRef(0);
  const displayRetryCountRef = useRef(0);
  const displayRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshDisplays = useCallback(async () => {
    const electronAPI = window.electronAPI;
    if (!electronAPI) return false;

    if (displayRetryTimerRef.current) {
      clearTimeout(displayRetryTimerRef.current);
      displayRetryTimerRef.current = null;
    }
    const requestId = ++displayRequestRef.current;
    setDisplayDiscoveryStatus("loading");
    try {
      const displaysList = await electronAPI.getDisplays();
      if (requestId !== displayRequestRef.current) return false;
      if (!Array.isArray(displaysList) || displaysList.length === 0) {
        throw new Error("No displays were returned.");
      }
      setDisplays(displaysList);
      setDisplayDiscoveryStatus("ready");
      displayRetryCountRef.current = 0;
      if (displayRetryTimerRef.current) {
        clearTimeout(displayRetryTimerRef.current);
        displayRetryTimerRef.current = null;
      }
      return true;
    } catch {
      if (requestId !== displayRequestRef.current) return false;
      setDisplayDiscoveryStatus("error");
      if (displayRetryCountRef.current < 3 && !displayRetryTimerRef.current) {
        displayRetryCountRef.current += 1;
        const delayMs = 500 * 2 ** (displayRetryCountRef.current - 1);
        displayRetryTimerRef.current = setTimeout(() => {
          displayRetryTimerRef.current = null;
          void refreshDisplays();
        }, delayMs);
      }
      return false;
    }
  }, []);

  /** `windowKeys` asks about display outputs this machine may never have opened. */
  const refreshWindowStates = useCallback(async (windowKeys?: string[]) => {
    const electronAPI = window.electronAPI;
    if (!electronAPI) return false;
    const requestId = ++windowStateRequestRef.current;
    try {
      const states = await electronAPI.getWindowStates(windowKeys);
      if (requestId !== windowStateRequestRef.current) return false;
      setWindowStates(states);
      return true;
    } catch {
      // Retain the last known state after a rejected or stale IPC request.
      return false;
    }
  }, []);

  useEffect(() => {
    if (isElectron) {
      void refreshDisplays();
      void refreshWindowStates();
    }
  }, [isElectron, refreshDisplays, refreshWindowStates]);

  useEffect(() => {
    if (!isElectron || !window.electronAPI?.onDisplaysChanged) return;

    const unsubscribe = window.electronAPI.onDisplaysChanged(() => {
      displayRetryCountRef.current = 0;
      void refreshDisplays();
      void refreshWindowStates();
    });
    return unsubscribe;
  }, [isElectron, refreshDisplays, refreshWindowStates]);

  useEffect(() => () => {
    displayRequestRef.current += 1;
    windowStateRequestRef.current += 1;
    if (displayRetryTimerRef.current) {
      clearTimeout(displayRetryTimerRef.current);
      displayRetryTimerRef.current = null;
    }
  }, []);

  // Listen for window state changes from Electron
  useEffect(() => {
    if (!isElectron || !window.electronAPI?.onWindowStateChanged) return;

    const unsubscribe = window.electronAPI.onWindowStateChanged(() => {
      refreshWindowStates();
    });

    return () => {
      unsubscribe();
    };
  }, [isElectron, refreshWindowStates]);

  // Generic window management functions
  const openWindow = useCallback(
    async (windowType: WindowType, surface?: string) => {
      if (window.electronAPI) {
        const result = await window.electronAPI.openWindow(
          windowType,
          surface as "projector" | "monitor" | "stream" | undefined,
        );
        await refreshWindowStates();
        return result;
      }
      return false;
    },
    [refreshWindowStates],
  );

  const closeWindow = useCallback(
    async (windowType: WindowType) => {
      if (window.electronAPI) {
        const result = await window.electronAPI.closeWindow(windowType);
        await refreshWindowStates();
        return result;
      }
      return false;
    },
    [refreshWindowStates],
  );

  const focusWindow = useCallback(async (windowType: WindowType) => {
    if (window.electronAPI) {
      return await window.electronAPI.focusWindow(windowType);
    }
    return false;
  }, []);

  const toggleWindowFullscreen = useCallback(
    async (windowType: WindowType) => {
      if (window.electronAPI) {
        const result =
          await window.electronAPI.toggleWindowFullscreen(windowType);
        // Wait longer for fullscreen transition and event to complete
        await new Promise((resolve) => setTimeout(resolve, 400));
        await refreshWindowStates();
        return result;
      }
      return false;
    },
    [refreshWindowStates],
  );

  const moveWindowToDisplay = useCallback(
    async (windowType: WindowType, displayId: number) => {
      if (window.electronAPI) {
        try {
          const result = await window.electronAPI.moveWindowToDisplay(
            windowType,
            displayId,
          );
          await refreshWindowStates();
          return result;
        } catch {
          return "placement-failed";
        }
      }
      return "window-not-open";
    },
    [refreshWindowStates],
  );

  const openWindowOnDisplay = useCallback(
    async (
      windowType: WindowType,
      displayId: number,
      surface?: "projector" | "monitor" | "stream",
    ): Promise<WindowPlacementResult> => {
      if (!window.electronAPI) return "window-not-open";
      try {
        const result = await window.electronAPI.openWindowOnDisplay(
          windowType,
          displayId,
          surface,
        );
        await refreshWindowStates();
        return result;
      } catch {
        return "placement-failed";
      }
    },
    [refreshWindowStates],
  );

  const identifyDisplay = useCallback(
    async (displayId: number, generation: number) => {
      if (window.electronAPI?.identifyDisplay) {
        return await window.electronAPI.identifyDisplay(displayId, generation);
      }
      return false;
    },
    [],
  );

  const identifyDisplayForWindow = useCallback(
    async (windowType: WindowType, generation: number) => {
      if (window.electronAPI?.identifyDisplayForWindow) {
        return await window.electronAPI.identifyDisplayForWindow(
          windowType,
          generation,
        );
      }
      return false;
    },
    [],
  );

  const hideIdentifyDisplay = useCallback(async () => {
    if (window.electronAPI?.hideIdentifyDisplay) {
      return await window.electronAPI.hideIdentifyDisplay();
    }
    return false;
  }, []);

  const cancelIdentifyDisplay = useCallback(async (generation: number) => {
    if (window.electronAPI?.cancelIdentifyDisplay) {
      return await window.electronAPI.cancelIdentifyDisplay(generation);
    }
    return false;
  }, []);

  const setDisplayPreference = useCallback(
    async (windowType: WindowType, displayId: number) => {
      if (window.electronAPI) {
        const result = await window.electronAPI.setDisplayPreference(
          windowType,
          displayId,
        );
        await refreshWindowStates();
        return result;
      }
      return false;
    },
    [refreshWindowStates],
  );

  const setWindowAlwaysOnTop = useCallback(
    async (windowType: WindowType, enabled: boolean) => {
      if (!window.electronAPI) return false;
      const result = await window.electronAPI.setWindowAlwaysOnTop(
        windowType,
        enabled,
      );
      await refreshWindowStates();
      return result;
    },
    [refreshWindowStates],
  );

  return {
    isElectron,
    displays,
    displayDiscoveryStatus,
    windowStates,
    refreshDisplays,
    refreshWindowStates,
    // Generic window management functions
    openWindow,
    closeWindow,
    focusWindow,
    toggleWindowFullscreen,
    moveWindowToDisplay,
      openWindowOnDisplay,
    setDisplayPreference,
    identifyDisplay,
    identifyDisplayForWindow,
    hideIdentifyDisplay,
    cancelIdentifyDisplay,
    setWindowAlwaysOnTop,
  };
};
