/* eslint-disable @typescript-eslint/no-explicit-any */
import { lazy, type ComponentType, type LazyExoticComponent } from "react";

/**
 * Route-level lazy loading that survives a deploy.
 *
 * A deploy replaces hashed chunk filenames. A session opened before the deploy
 * still references the old names, so navigating to a route whose chunk was not
 * already loaded can 404. Retry the import once, then reload once for that
 * route. If the route still fails after reload, let its error boundary handle
 * the error instead of entering a reload loop.
 */

const RELOAD_FLAG_PREFIX = "worshipsync:chunk-reload:";
const RETRY_DELAY_MS = 300;

type ModuleLoader<T> = () => Promise<{ default: T }>;
type ReloadAttemptState = "available" | "already-attempted" | "unavailable";

const getReloadFlag = (recoveryKey: string) =>
  `${RELOAD_FLAG_PREFIX}${encodeURIComponent(recoveryKey)}`;

/**
 * Storage can be disabled by browser privacy settings. In that case automatic
 * reload is unsafe because the guard would not survive the reload, so fail
 * closed and let the surrounding error boundary show its normal fallback.
 */
const markReloadAttempt = (recoveryKey: string): ReloadAttemptState => {
  try {
    const storage = window.sessionStorage;
    const flag = getReloadFlag(recoveryKey);
    if (storage.getItem(flag) === "1") return "already-attempted";

    storage.setItem(flag, "1");
    return storage.getItem(flag) === "1" ? "available" : "unavailable";
  } catch {
    return "unavailable";
  }
};

const clearReloadAttempt = (recoveryKey: string): void => {
  try {
    window.sessionStorage.removeItem(getReloadFlag(recoveryKey));
  } catch {
    // A failed clear leaves recovery disabled for this route, which is safe.
  }
};

const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const reloadPage = (): void => {
  window.location.reload();
};

export const loadChunk = async <T>(
  load: ModuleLoader<T>,
  recoveryKey: string,
  /** Injectable so the reload path is testable; jsdom forbids stubbing location. */
  reload: () => void = reloadPage,
): Promise<{ default: T }> => {
  try {
    const loaded = await load();
    clearReloadAttempt(recoveryKey);
    return loaded;
  } catch {
    await wait(RETRY_DELAY_MS);
  }

  try {
    const loaded = await load();
    clearReloadAttempt(recoveryKey);
    return loaded;
  } catch (error) {
    const reloadAttempt = markReloadAttempt(recoveryKey);
    if (reloadAttempt !== "available") {
      throw error;
    }
    reload();
    // Never settles: the reload replaces the document. Resolving or throwing
    // here would flash the error boundary in the moment before navigation.
    return new Promise<{ default: T }>(() => {});
  }
};

export const lazyRoute = <T extends ComponentType<any>>(
  load: ModuleLoader<T>,
  /** Stable across deployments so a broken route keeps its own reload guard. */
  recoveryKey: string,
): LazyExoticComponent<T> => lazy(() => loadChunk(load, recoveryKey));
