import { act } from "@testing-library/react";
import { App } from "@capacitor/app";
import { isCapacitorNative } from "./environment";
import { subscribeToNativeRecovery } from "./nativeLifecycle";

jest.mock("./environment", () => ({ isCapacitorNative: jest.fn(() => false) }));
jest.mock("@capacitor/app", () => ({ App: { addListener: jest.fn() } }));

describe("subscribeToNativeRecovery", () => {
  let visibility: DocumentVisibilityState;
  let originalOnline: boolean;
  let online: boolean;

  beforeEach(() => {
    jest.useFakeTimers();
    originalOnline = navigator.onLine;
    online = true;
    visibility = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => online,
    });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.mocked(isCapacitorNative).mockReturnValue(false);
    jest.mocked(App.addListener).mockReset();
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => originalOnline,
    });
  });

  it("recovers browser and PWA sessions after backgrounding or a network outage", () => {
    const recover = jest.fn();
    const unsubscribe = subscribeToNativeRecovery(recover);

    act(() => {
      window.dispatchEvent(new Event("offline"));
      visibility = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pagehide"));
      jest.advanceTimersByTime(10_000);
      window.dispatchEvent(new Event("online"));
      visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pageshow"));
      window.dispatchEvent(new Event("focus"));
    });

    expect(recover).toHaveBeenCalledTimes(1);
    unsubscribe();
    act(() => window.dispatchEvent(new Event("online")));
    expect(recover).toHaveBeenCalledTimes(1);
  });

  it("uses pagehide and pageshow when visibility events are not delivered", () => {
    const recover = jest.fn();
    const unsubscribe = subscribeToNativeRecovery(recover);

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
      jest.advanceTimersByTime(10_000);
      window.dispatchEvent(new Event("pageshow"));
      window.dispatchEvent(new Event("focus"));
    });

    expect(recover).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("coalesces native resume with page restoration and focus events", async () => {
    jest.mocked(isCapacitorNative).mockReturnValue(true);
    let nativeStateListener: ((state: { isActive: boolean }) => void) | undefined;
    const remove = jest.fn();
    jest.mocked(App.addListener).mockImplementation(((_event, listener) => {
      nativeStateListener = listener as (state: { isActive: boolean }) => void;
      return Promise.resolve({ remove } as never);
    }) as typeof App.addListener);
    const recover = jest.fn();
    const unsubscribe = subscribeToNativeRecovery(recover);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() => {
      nativeStateListener?.({ isActive: false });
      window.dispatchEvent(new Event("pagehide"));
      jest.advanceTimersByTime(10_000);
      visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pageshow"));
      window.dispatchEvent(new Event("focus"));
      nativeStateListener?.({ isActive: true });
      jest.advanceTimersByTime(15_000);
    });

    expect(recover).toHaveBeenCalledTimes(1);
    unsubscribe();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it("recovers immediately when connectivity is restored", () => {
    const recover = jest.fn();
    const unsubscribe = subscribeToNativeRecovery(recover);

    act(() => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
    });

    expect(recover).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("keeps an offline resume from consuming connectivity recovery within 500 ms", () => {
    const recover = jest.fn();
    const unsubscribe = subscribeToNativeRecovery(recover);

    act(() => {
      visibility = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      jest.advanceTimersByTime(10_000);
      visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(recover).toHaveBeenCalledTimes(1);
    act(() => {
      online = false;
      window.dispatchEvent(new Event("offline"));
      visibility = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      jest.advanceTimersByTime(100);
      visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
      jest.advanceTimersByTime(400);
      online = true;
      window.dispatchEvent(new Event("online"));
    });

    expect(recover).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it("records a missed offline event when resuming and recovers on the next online event", () => {
    const recover = jest.fn();
    const unsubscribe = subscribeToNativeRecovery(recover);

    act(() => {
      visibility = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      jest.advanceTimersByTime(10_000);
      online = false;
      visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(recover).not.toHaveBeenCalled();
    act(() => {
      online = true;
      window.dispatchEvent(new Event("online"));
    });

    expect(recover).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("records a missed offline event on native resume and recovers on connectivity restoration", async () => {
    jest.mocked(isCapacitorNative).mockReturnValue(true);
    let nativeStateListener: ((state: { isActive: boolean }) => void) | undefined;
    jest.mocked(App.addListener).mockImplementation(((_event, listener) => {
      nativeStateListener = listener as (state: { isActive: boolean }) => void;
      return Promise.resolve({ remove: jest.fn() } as never);
    }) as typeof App.addListener);
    const recover = jest.fn();
    const unsubscribe = subscribeToNativeRecovery(recover);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() => {
      nativeStateListener?.({ isActive: false });
      jest.advanceTimersByTime(10_000);
      online = false;
      nativeStateListener?.({ isActive: true });
    });

    expect(recover).not.toHaveBeenCalled();
    act(() => {
      online = true;
      window.dispatchEvent(new Event("online"));
    });

    expect(recover).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("waits for a bounded foreground grace period before asking sync to recover", async () => {
    jest.mocked(isCapacitorNative).mockReturnValue(true);
    jest.mocked(App.addListener).mockImplementation(
      (() => Promise.resolve({ remove: jest.fn() } as never)) as typeof App.addListener,
    );
    const recover = jest.fn();
    const unsubscribe = subscribeToNativeRecovery(recover);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
      jest.advanceTimersByTime(10_000);
      window.dispatchEvent(new Event("pageshow"));
      jest.advanceTimersByTime(14_999);
    });

    expect(recover).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));
    expect(recover).toHaveBeenCalledWith({
      reason: "foreground",
      interruptedAt: expect.any(Number),
      resumedAt: expect.any(Number),
      native: true,
    });
    unsubscribe();
  });

  it("reschedules a qualifying native recovery after a shorter interruption", async () => {
    jest.mocked(isCapacitorNative).mockReturnValue(true);
    let nativeStateListener: ((state: { isActive: boolean }) => void) | undefined;
    jest.mocked(App.addListener).mockImplementation(((_event, listener) => {
      nativeStateListener = listener as (state: { isActive: boolean }) => void;
      return Promise.resolve({ remove: jest.fn() } as never);
    }) as typeof App.addListener);
    const recover = jest.fn();
    const unsubscribe = subscribeToNativeRecovery(recover);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    let interruptedAt = 0;
    act(() => {
      interruptedAt = Date.now();
      nativeStateListener?.({ isActive: false });
      jest.advanceTimersByTime(10_000);
      nativeStateListener?.({ isActive: true });
      jest.advanceTimersByTime(5_000);
      nativeStateListener?.({ isActive: false });
      jest.advanceTimersByTime(1_000);
      nativeStateListener?.({ isActive: true });
      jest.advanceTimersByTime(14_999);
    });

    expect(recover).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1));

    expect(recover).toHaveBeenCalledWith({
      reason: "foreground",
      interruptedAt,
      resumedAt: expect.any(Number),
      native: true,
    });
    unsubscribe();
  });

  it("preserves immediate browser foreground recovery", () => {
    const recover = jest.fn();
    const unsubscribe = subscribeToNativeRecovery(recover);

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
      jest.advanceTimersByTime(10_000);
      window.dispatchEvent(new Event("pageshow"));
    });

    expect(recover).toHaveBeenCalledWith({
      reason: "foreground",
      interruptedAt: expect.any(Number),
      resumedAt: expect.any(Number),
      native: false,
    });
    unsubscribe();
  });
});
