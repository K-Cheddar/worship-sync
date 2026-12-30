import { app, screen, BrowserWindow } from "electron";
import { join } from "node:path";
import * as fs from "node:fs";
import {
  findDisplayByBounds,
  findDisplayById,
  getAccessibleMainWindowBounds,
  pickFallbackDisplay,
} from "./windowDisplayMatch";

/**
 * Key identifying a display window. The three original surfaces keep the keys
 * "projector", "monitor", and "board"; windows opened for a display output use
 * that output's id, so a church can run as many as it has screens.
 */
export type WindowType = string;

/** Windows that predate display outputs and are always available. */
export const BUILT_IN_WINDOW_KEYS = ["projector", "monitor", "board"] as const;

export interface SavedDisplayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState {
  /**
   * Render profile this window was opened with. Persisted so a window for a
   * display output can be rebuilt on launch, when the main process has no
   * access to the church registry.
   */
  surface?: string;
  /** Per-workstation override; absent means use the display surface default. */
  alwaysOnTopPreference?: boolean;
  displayId?: number;
  /** Saved display bounds for matching after reboot (display IDs can change on Windows) */
  displayBounds?: SavedDisplayBounds;
  wasOpen?: boolean; // Track if window was open when app closed
}

export interface MainWindowState {
  bounds?: SavedDisplayBounds;
  isMaximized?: boolean;
}

export interface WindowStates {
  /** Per-window state, keyed by window key. */
  displays: Record<string, WindowState>;
  main?: MainWindowState;
}

// Default window states
const DEFAULT_WINDOW_STATES: WindowStates = { displays: {} };

/**
 * Older builds stored each window at the top level (`{ projector: {...} }`).
 * Fold those into `displays` so an existing install keeps its screen
 * assignments instead of reopening every window on the primary display.
 */
const migrateStates = (raw: Record<string, unknown>): WindowStates => {
  if (raw.displays && typeof raw.displays === "object") {
    return {
      displays: (raw.displays as Record<string, WindowState>) ?? {},
      main: raw.main as MainWindowState | undefined,
    };
  }
  const displays: Record<string, WindowState> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === "main" || !value || typeof value !== "object") continue;
    displays[key] = value as WindowState;
  }
  return { displays, main: raw.main as MainWindowState | undefined };
};

export class WindowStateManager {
  private stateFilePath: string;
  private states: WindowStates;

  constructor() {
    this.stateFilePath = join(app.getPath("userData"), "window-states.json");
    this.states = this.loadStates();
  }

  private loadStates(): WindowStates {
    try {
      if (fs.existsSync(this.stateFilePath)) {
        const data = fs.readFileSync(this.stateFilePath, "utf-8");
        return migrateStates(JSON.parse(data) as Record<string, unknown>);
      }
    } catch (error) {
      console.error("Error loading window states:", error);
    }
    return { ...DEFAULT_WINDOW_STATES };
  }

  private saveStates(): void {
    try {
      fs.writeFileSync(
        this.stateFilePath,
        JSON.stringify(this.states, null, 2),
        "utf-8",
      );
    } catch (error) {
      console.error("Error saving window states:", error);
    }
  }

  /** Every window key with saved state, including display output windows. */
  listKeys(): string[] {
    return Object.keys(this.states.displays);
  }

  /** Remember the render profile so the window can be recreated on launch. */
  rememberSurface(windowType: WindowType, surface?: string): void {
    if (!surface) return;
    const existing = this.states.displays[windowType] ?? {};
    if (existing.surface === surface) return;
    this.states.displays[windowType] = { ...existing, surface };
    this.saveStates();
  }

  setAlwaysOnTopPreference(
    windowType: WindowType,
    enabled: boolean,
  ): void {
    const existing = this.states.displays[windowType] ?? {};
    if (existing.alwaysOnTopPreference === enabled) return;
    this.states.displays[windowType] = {
      ...existing,
      alwaysOnTopPreference: enabled,
    };
    this.saveStates();
  }

  getState(windowType: WindowType): WindowState {
    return this.states.displays[windowType] ?? {};
  }

  saveWindowState(windowType: WindowType, window: BrowserWindow): void {
    // Display IDs and bounds are the operator's saved preference. A temporary
    // launch fallback must not replace a preference whose screen is offline.
    const existing = this.states.displays[windowType] ?? {};
    this.states.displays[windowType] = {
      // Keep the render profile: it is what rebuilds the route on next launch,
      // and a save on move or ready-to-show must not drop it.
      ...existing,
      wasOpen: true,
    };

    // A new window with no saved choice adopts its initial physical placement.
    // Explicit placement and later moves save only after native confirmation.
    if (existing.displayId === undefined) {
      const actualDisplay = screen.getDisplayMatching(window.getBounds());
      const b = actualDisplay.bounds;
      this.states.displays[windowType].displayId = actualDisplay.id;
      this.states.displays[windowType].displayBounds = {
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height,
      };
    }

    this.saveStates();
  }

  /**
   * Mark a window as closed
   */
  markWindowClosed(windowType: WindowType) {
    if (!this.states.displays[windowType]) return;
    this.states.displays[windowType].wasOpen = false;
    this.saveStates();
  }

  /**
   * Check if window was open when app last closed
   */
  wasWindowOpen(windowType: WindowType): boolean {
    return this.states.displays[windowType]?.wasOpen ?? false;
  }

  /**
   * Get the best display for a window based on saved state.
   * Uses displayId first; if not found (e.g. IDs changed after reboot), matches by saved bounds.
   */
  getDisplayForWindow(windowType: WindowType) {
    const state = this.getState(windowType);
    const displays = screen.getAllDisplays();

    const byId = findDisplayById(displays, state.displayId);
    if (byId) return byId;

    const byBounds = findDisplayByBounds(displays, state.displayBounds);
    if (byBounds) return byBounds;

    return pickFallbackDisplay(
      displays,
      windowType,
      screen.getPrimaryDisplay(),
    );
  }

  /**
   * Get window bounds for a specific display (always fullscreen)
   */
  getWindowBounds(display: Electron.Display): {
    x: number;
    y: number;
    width: number;
    height: number;
  } {
    // Windows are always fullscreen, so just use the display's bounds
    return {
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
    };
  }

  /**
   * Set display preference for a window (also saves bounds for stable matching after reboot)
   */
  setDisplayPreference(windowType: WindowType, displayId: number): boolean {
    const display = screen.getAllDisplays().find((d) => d.id === displayId);
    if (!display) return false;
    const b = display.bounds;
    const existing = this.states.displays[windowType] ?? {};
    this.states.displays[windowType] = {
      ...existing,
      displayId,
      displayBounds: { x: b.x, y: b.y, width: b.width, height: b.height },
    };
    this.saveStates();
    return true;
  }

  getMainWindowState(): MainWindowState | undefined {
    return this.states.main;
  }

  saveMainWindowState(window: BrowserWindow): void {
    const bounds = window.isMaximized() ? window.getNormalBounds() : window.getBounds();
    this.states.main = {
      bounds: {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
      },
      isMaximized: window.isMaximized(),
    };
    this.saveStates();
  }

  /**
   * Returns bounds for the main window: restored from state if valid on current displays,
   * otherwise undefined (caller should use defaults).
   */
  getMainWindowBounds(): SavedDisplayBounds | undefined {
    const main = this.states.main?.bounds;
    if (!main || main.width <= 0 || main.height <= 0) return undefined;

    const displays = screen.getAllDisplays();
    return getAccessibleMainWindowBounds(
      main,
      displays,
      screen.getPrimaryDisplay(),
    );
  }

  wasMainWindowMaximized(): boolean {
    return this.states.main?.isMaximized ?? false;
  }
}
