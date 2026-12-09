import {
  beginActiveControllerPresence,
  getControllerPresenceScope,
  getContentDatabaseClientPresence,
  isOnlyActiveContentDatabaseClient,
  isOnlyActiveController,
  notifyActiveControllerPresenceChanged,
  subscribeToActiveControllerPresence,
  waitForExclusiveContentDatabaseClient,
} from "./activeControllerPresence";

describe("active Controller presence inventory", () => {
  it("notifies subscribers when RTDB connectivity changes", () => {
    const listener = jest.fn();
    const unsubscribe = subscribeToActiveControllerPresence(listener);

    notifyActiveControllerPresenceChanged();

    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it("allows cleanup only when a complete inventory shows this as the sole Controller", () => {
    const scope = getControllerPresenceScope("church-1", "content-db");
    const presence = beginActiveControllerPresence(scope);

    expect(isOnlyActiveController(scope, "host-1")).toBe(false);
    presence.publish(["host-1"]);
    expect(isOnlyActiveController(scope, "host-1")).toBe(true);
    expect(isOnlyActiveController(scope, "host-2")).toBe(false);

    presence.publish(["host-1", "host-2"]);
    expect(isOnlyActiveController(scope, "host-1")).toBe(false);
    presence.publish(null);
    expect(isOnlyActiveController(scope, "host-1")).toBe(false);
    presence.release();
  });

  it("prevents a stale tracker from replacing a newer inventory", () => {
    const scope = getControllerPresenceScope("church-1", "content-db");
    const stalePresence = beginActiveControllerPresence(scope);
    const currentPresence = beginActiveControllerPresence(scope);

    stalePresence.publish(["host-1"]);
    expect(isOnlyActiveController(scope, "host-1")).toBe(false);
    currentPresence.publish(["host-2"]);
    expect(isOnlyActiveController(scope, "host-2")).toBe(true);
    stalePresence.release();
    expect(isOnlyActiveController(scope, "host-2")).toBe(true);
    currentPresence.release();
  });

  it("rejects an old active-instance snapshot even when it last showed one Controller", () => {
    jest.useFakeTimers();
    const scope = getControllerPresenceScope("church-1", "content-db");
    const presence = beginActiveControllerPresence(scope);
    presence.publish(["host-1"]);
    expect(isOnlyActiveController(scope, "host-1")).toBe(true);

    jest.advanceTimersByTime(40 * 60 * 1000 + 1);
    expect(isOnlyActiveController(scope, "host-1")).toBe(false);
    presence.release();
    jest.useRealTimers();
  });

  it("blocks recovery while any other application client is present", () => {
    const scope = getControllerPresenceScope("church-1", "content-db");
    const presence = beginActiveControllerPresence(scope);
    presence.publish(["host-1"], []);
    expect(getContentDatabaseClientPresence(scope, "host-1")).toBe("unknown");
    expect(isOnlyActiveContentDatabaseClient(scope, "host-1")).toBe(false);

    presence.publish(["host-1"], ["host-1", "pwa-host"]);

    expect(isOnlyActiveController(scope, "host-1")).toBe(true);
    expect(getContentDatabaseClientPresence(scope, "host-1")).toBe("busy");
    expect(isOnlyActiveContentDatabaseClient(scope, "host-1")).toBe(false);

    presence.publish(["host-1"], ["host-1"]);
    expect(isOnlyActiveContentDatabaseClient(scope, "host-1")).toBe(true);
    presence.release();
  });

  it("waits for a fresh exclusive application snapshot and fails closed on uncertainty", async () => {
    const scope = getControllerPresenceScope("church-1", "content-db");
    const presence = beginActiveControllerPresence(scope);
    const wait = waitForExclusiveContentDatabaseClient(scope, "host-1", 5_000);
    presence.publish(["host-1"], ["host-1", "host-2"]);
    presence.publish(["host-1"], ["host-1"]);
    await expect(wait).resolves.toBe(true);

    jest.useFakeTimers();
    presence.publish(["host-1"], ["host-1", "host-2"]);
    const busyWait = waitForExclusiveContentDatabaseClient(scope, "host-1", 100);
    jest.advanceTimersByTime(100);
    await expect(busyWait).resolves.toBe(false);
    jest.useRealTimers();

    presence.publish(null, null);
    expect(getContentDatabaseClientPresence(scope, "host-1")).toBe("unknown");
    presence.release();
  });
});
