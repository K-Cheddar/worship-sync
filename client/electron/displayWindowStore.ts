export type DisplayWindowStatus = "loading" | "ready" | "failed";
export type DisplayWindowReadiness = DisplayWindowStatus | "closed";

type DisplayWindowEntry = {
  window: unknown;
  status: DisplayWindowStatus;
  mainFrameLoaded: boolean;
  loadAttemptId: number;
  navigationStarted: boolean;
  error?: string;
  readiness: Promise<DisplayWindowReadiness>;
  resolveReadiness: (status: DisplayWindowReadiness) => void;
  cleanups: Set<() => void>;
};

const displayWindows = new Map<string, DisplayWindowEntry>();

const createReadiness = () => {
  let resolveReadiness!: (status: DisplayWindowReadiness) => void;
  const readiness = new Promise<DisplayWindowReadiness>((resolve) => {
    resolveReadiness = resolve;
  });
  return { readiness, resolveReadiness };
};

const retireEntry = (entry: DisplayWindowEntry): void => {
  entry.resolveReadiness("closed");
  for (const cleanup of entry.cleanups) {
    try {
      cleanup();
    } catch {
      // Continue retiring the entry when a native window is already destroyed.
    }
  }
  entry.cleanups.clear();
};

export function getDisplayWindow(displayType: string): unknown {
  return displayWindows.get(displayType)?.window ?? null;
}

export function getDisplayWindowStatus(
  displayType: string,
): { status: DisplayWindowStatus; mainFrameLoaded: boolean; error?: string } | null {
  const entry = displayWindows.get(displayType);
  return entry
    ? {
        status: entry.status,
        mainFrameLoaded: entry.mainFrameLoaded,
        ...(entry.error ? { error: entry.error } : {}),
      }
    : null;
}

export function getDisplayWindowLoadAttemptId(
  displayType: string,
  expectedWindow: unknown,
): number | null {
  const entry = displayWindows.get(displayType);
  return entry?.window === expectedWindow ? entry.loadAttemptId : null;
}

export function markDisplayWindowMainFrameLoaded(
  displayType: string,
  expectedWindow: unknown,
  loadAttemptId: number,
): boolean {
  const entry = displayWindows.get(displayType);
  if (!entry || entry.window !== expectedWindow || entry.status !== "loading" ||
    entry.loadAttemptId !== loadAttemptId) {
    return false;
  }
  entry.mainFrameLoaded = true;
  return true;
}

/** Invalidates readiness before an explicit renderer reload begins. */
export function beginDisplayWindowLoad(
  displayType: string,
  expectedWindow: unknown,
): number | null {
  const entry = displayWindows.get(displayType);
  if (!entry || entry.window !== expectedWindow) return null;
  if (entry.status !== "loading") {
    const deferred = createReadiness();
    entry.readiness = deferred.readiness;
    entry.resolveReadiness = deferred.resolveReadiness;
  }
  entry.loadAttemptId += 1;
  entry.navigationStarted = false;
  entry.status = "loading";
  entry.mainFrameLoaded = false;
  entry.error = undefined;
  return entry.loadAttemptId;
}

/** Binds a main-frame navigation event to the current reload attempt. */
export function markDisplayWindowNavigationStarted(
  displayType: string,
  expectedWindow: unknown,
): number | null {
  const entry = displayWindows.get(displayType);
  if (!entry || entry.window !== expectedWindow) return null;
  if (entry.status === "loading" && !entry.navigationStarted) {
    entry.navigationStarted = true;
    return entry.loadAttemptId;
  }
  const loadAttemptId = beginDisplayWindowLoad(displayType, expectedWindow);
  if (loadAttemptId !== null) entry.navigationStarted = true;
  return loadAttemptId;
}

export function waitForDisplayWindowReadiness(
  displayType: string,
  expectedWindow: unknown,
): Promise<DisplayWindowReadiness> {
  const entry = displayWindows.get(displayType);
  if (!entry || entry.window !== expectedWindow) return Promise.resolve("closed");
  return entry.readiness;
}

export function markDisplayWindowReady(
  displayType: string,
  expectedWindow: unknown,
  loadAttemptId: number,
): boolean {
  const entry = displayWindows.get(displayType);
  if (!entry || entry.window !== expectedWindow || entry.status !== "loading" ||
    entry.loadAttemptId !== loadAttemptId) {
    return false;
  }
  entry.status = "ready";
  entry.error = undefined;
  entry.resolveReadiness("ready");
  return true;
}

export function markDisplayWindowFailed(
  displayType: string,
  expectedWindow: unknown,
  error: string,
  loadAttemptId: number,
): boolean {
  const entry = displayWindows.get(displayType);
  if (!entry || entry.window !== expectedWindow || entry.loadAttemptId !== loadAttemptId) return false;
  if (entry.status === "failed") return false;
  entry.status = "failed";
  entry.error = error;
  entry.resolveReadiness("failed");
  return true;
}

export function addDisplayWindowCleanup(
  displayType: string,
  expectedWindow: unknown,
  cleanup: () => void,
): void {
  const entry = displayWindows.get(displayType);
  if (!entry || entry.window !== expectedWindow) {
    cleanup();
    return;
  }
  entry.cleanups.add(cleanup);
}

export function setDisplayWindow(
  displayType: string,
  window: unknown | null,
): void {
  const previous = displayWindows.get(displayType);
  if (previous) retireEntry(previous);
  if (window == null) {
    displayWindows.delete(displayType);
    return;
  }

  const { readiness, resolveReadiness } = createReadiness();
  displayWindows.set(displayType, {
    window,
    status: "loading",
    mainFrameLoaded: false,
    loadAttemptId: 1,
    navigationStarted: false,
    readiness,
    resolveReadiness,
    cleanups: new Set(),
  });
}

/** Requests closure without changing ownership; the owner's `closed` callback clears it. */
export function requestDisplayWindowClose(displayType: string): boolean {
  const window = getDisplayWindow(displayType) as {
    isDestroyed: () => boolean;
    close: () => void;
  } | null;
  if (!window || window.isDestroyed()) return false;
  window.close();
  return true;
}

/** Clears a registration only when the callback still belongs to its owner. */
export function clearDisplayWindowIfMatches(
  displayType: string,
  expectedWindow: unknown,
  onCurrentWindowClosed?: () => void,
): boolean {
  const entry = displayWindows.get(displayType);
  if (!entry || entry.window !== expectedWindow) return false;
  retireEntry(entry);
  displayWindows.delete(displayType);
  onCurrentWindowClosed?.();
  return true;
}

export function hasDisplayWindow(displayType: string): boolean {
  return displayWindows.has(displayType);
}

/** Keys of every registered window, including one that is still loading or failed. */
export function listDisplayWindowKeys(): string[] {
  return Array.from(displayWindows.keys());
}

/** Clear all stored windows (for testing or teardown). */
export function clearDisplayWindows(): void {
  for (const entry of displayWindows.values()) retireEntry(entry);
  displayWindows.clear();
}
