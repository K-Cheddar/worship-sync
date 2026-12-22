import { beforeEach, describe, expect, it } from "@jest/globals";
import {
  getDisplayWindow,
  setDisplayWindow,
  clearDisplayWindowIfMatches,
  requestDisplayWindowClose,
  hasDisplayWindow,
  clearDisplayWindows,
  getDisplayWindowStatus,
  waitForDisplayWindowReadiness,
  markDisplayWindowMainFrameLoaded,
  markDisplayWindowReady,
  markDisplayWindowFailed,
  addDisplayWindowCleanup,
} from "./displayWindowStore";

describe("displayWindowStore", () => {
  beforeEach(() => {
    clearDisplayWindows();
  });

  it("getDisplayWindow returns null when never set", () => {
    expect(getDisplayWindow("projector")).toBeNull();
    expect(getDisplayWindow("monitor")).toBeNull();
  });

  it("setDisplayWindow then getDisplayWindow returns the value", () => {
    const mockWindow = { id: "proj-1" };
    setDisplayWindow("projector", mockWindow);
    expect(getDisplayWindow("projector")).toBe(mockWindow);
  });

  it("setDisplayWindow with null removes the entry", () => {
    setDisplayWindow("projector", { id: "proj-1" });
    setDisplayWindow("projector", null);
    expect(getDisplayWindow("projector")).toBeNull();
  });

  it("hasDisplayWindow returns false when not set, true when set", () => {
    expect(hasDisplayWindow("projector")).toBe(false);
    setDisplayWindow("projector", {});
    expect(hasDisplayWindow("projector")).toBe(true);
    setDisplayWindow("projector", null);
    expect(hasDisplayWindow("projector")).toBe(false);
  });

  it("stores multiple display types independently", () => {
    const projector = { type: "projector" };
    const monitor = { type: "monitor" };
    setDisplayWindow("projector", projector);
    setDisplayWindow("monitor", monitor);
    expect(getDisplayWindow("projector")).toBe(projector);
    expect(getDisplayWindow("monitor")).toBe(monitor);
    setDisplayWindow("projector", null);
    expect(getDisplayWindow("projector")).toBeNull();
    expect(getDisplayWindow("monitor")).toBe(monitor);
  });

  it("ignores an obsolete window close callback after same-key replacement", () => {
    const oldWindow = { id: "old-projector" };
    const replacement = { id: "new-projector" };
    const windowState = { isOpen: true };
    setDisplayWindow("projector", oldWindow);
    clearDisplayWindowIfMatches("projector", oldWindow); // surface change disowns old
    setDisplayWindow("projector", replacement);

    const staleCloseWasCurrent = clearDisplayWindowIfMatches(
      "projector",
      oldWindow,
      () => { windowState.isOpen = false; },
    );

    expect(staleCloseWasCurrent).toBe(false);
    expect(getDisplayWindow("projector")).toBe(replacement);
    expect(hasDisplayWindow("projector")).toBe(true);
    expect(windowState.isOpen).toBe(true);
  });

  it("keeps a programmatically closing window registered until its closed callback", () => {
    const window = { isDestroyed: jest.fn(() => false), close: jest.fn() };
    const events: string[] = [];
    let wasOpen = true;
    setDisplayWindow("projector", window);

    expect(requestDisplayWindowClose("projector")).toBe(true);
    expect(window.close).toHaveBeenCalledTimes(1);
    expect(getDisplayWindow("projector")).toBe(window);
    expect(wasOpen).toBe(true);
    expect(events).toEqual([]);

    const closedWasCurrent = clearDisplayWindowIfMatches("projector", window, () => {
      wasOpen = false;
      events.push("closed");
    });

    expect(closedWasCurrent).toBe(true);
    expect(getDisplayWindow("projector")).toBeNull();
    expect(wasOpen).toBe(false);
    expect(events).toEqual(["closed"]);
  });

  it("does not claim a destroyed or missing window was closed by request", () => {
    setDisplayWindow("projector", { isDestroyed: () => true, close: jest.fn() });
    expect(requestDisplayWindowClose("projector")).toBe(false);
    setDisplayWindow("projector", null);
    expect(requestDisplayWindowClose("projector")).toBe(false);
  });

  it("tracks successful main-frame loading separately from initial paint", async () => {
    const window = { id: "projector" };
    setDisplayWindow("projector", window);
    expect(getDisplayWindowStatus("projector")).toEqual({
      status: "loading",
      mainFrameLoaded: false,
    });
    const readiness = waitForDisplayWindowReadiness("projector", window);
    expect(markDisplayWindowMainFrameLoaded("projector", window)).toBe(true);
    expect(getDisplayWindowStatus("projector")).toEqual({
      status: "loading",
      mainFrameLoaded: true,
    });
    expect(markDisplayWindowReady("projector", window)).toBe(true);
    await expect(readiness).resolves.toBe("ready");
    expect(getDisplayWindowStatus("projector")).toEqual({
      status: "ready",
      mainFrameLoaded: true,
    });
    expect(markDisplayWindowFailed("projector", window, "renderer gone")).toBe(true);
    expect(getDisplayWindowStatus("projector")).toEqual({
      status: "failed",
      mainFrameLoaded: true,
      error: "renderer gone",
    });
  });

  it("keeps a failed readiness lifecycle terminal when an obsolete ready callback arrives", async () => {
    const window = { id: "failed-projector" };
    setDisplayWindow("projector", window);
    const readiness = waitForDisplayWindowReadiness("projector", window);

    expect(markDisplayWindowFailed("projector", window, "renderer gone")).toBe(true);
    await expect(readiness).resolves.toBe("failed");
    expect(markDisplayWindowReady("projector", window)).toBe(false);
    expect(getDisplayWindowStatus("projector")).toEqual({
      status: "failed",
      mainFrameLoaded: false,
      error: "renderer gone",
    });
  });

  it("starts a fresh loading lifecycle when a failed window is replaced for recovery", async () => {
    const failedWindow = { id: "failed-projector" };
    const recoveredWindow = { id: "recovered-projector" };
    setDisplayWindow("projector", failedWindow);
    const failedReadiness = waitForDisplayWindowReadiness("projector", failedWindow);
    expect(markDisplayWindowFailed("projector", failedWindow, "renderer gone")).toBe(true);

    setDisplayWindow("projector", recoveredWindow);

    await expect(failedReadiness).resolves.toBe("failed");
    expect(getDisplayWindowStatus("projector")).toEqual({
      status: "loading",
      mainFrameLoaded: false,
    });
    const recoveredReadiness = waitForDisplayWindowReadiness(
      "projector",
      recoveredWindow,
    );
    expect(markDisplayWindowMainFrameLoaded("projector", recoveredWindow)).toBe(true);
    expect(markDisplayWindowReady("projector", recoveredWindow)).toBe(true);
    await expect(recoveredReadiness).resolves.toBe("ready");
  });

  it("releases obsolete listeners and prevents an old startup result changing a replacement", async () => {
    const oldWindow = { id: "old" };
    const replacement = { id: "replacement" };
    const cleanup = jest.fn();
    setDisplayWindow("projector", oldWindow);
    addDisplayWindowCleanup("projector", oldWindow, cleanup);
    const oldReadiness = waitForDisplayWindowReadiness("projector", oldWindow);

    setDisplayWindow("projector", replacement);
    expect(cleanup).toHaveBeenCalledTimes(1);
    await expect(oldReadiness).resolves.toBe("closed");
    expect(markDisplayWindowFailed("projector", oldWindow, "late crash")).toBe(false);
    expect(markDisplayWindowReady("projector", replacement)).toBe(true);
    expect(getDisplayWindowStatus("projector")).toEqual({
      status: "ready",
      mainFrameLoaded: false,
    });
  });

  it("resolves startup as closed when an operator closes before readiness", async () => {
    const window = { id: "starting" };
    setDisplayWindow("projector", window);
    const readiness = waitForDisplayWindowReadiness("projector", window);
    expect(clearDisplayWindowIfMatches("projector", window)).toBe(true);
    await expect(readiness).resolves.toBe("closed");
  });

  it("continues cleanup when a destroyed native window rejects one cleanup", () => {
    const window = { id: "destroyed" };
    const throwingCleanup = jest.fn(() => {
      throw new Error("native window destroyed");
    });
    const remainingCleanup = jest.fn();
    setDisplayWindow("projector", window);
    addDisplayWindowCleanup("projector", window, throwingCleanup);
    addDisplayWindowCleanup("projector", window, remainingCleanup);

    expect(() => setDisplayWindow("projector", null)).not.toThrow();
    expect(throwingCleanup).toHaveBeenCalledTimes(1);
    expect(remainingCleanup).toHaveBeenCalledTimes(1);
  });
});
