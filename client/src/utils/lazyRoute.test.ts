import { loadChunk } from "./lazyRoute";

const RELOAD_FLAG_PREFIX = "worshipsync:chunk-reload:";
const getReloadFlag = (recoveryKey: string) =>
  `${RELOAD_FLAG_PREFIX}${encodeURIComponent(recoveryKey)}`;

describe("loadChunk", () => {
  let reload: jest.Mock;

  beforeEach(() => {
    jest.useFakeTimers();
    window.sessionStorage.clear();
    reload = jest.fn();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  /** Drains the retry delay without waiting in real time. */
  const flush = async () => {
    await Promise.resolve();
    jest.advanceTimersByTime(500);
    await Promise.resolve();
    await Promise.resolve();
  };

  it("returns the module on first success", async () => {
    const mod = { default: "Component" };
    const load = jest.fn().mockResolvedValue(mod);

    await expect(loadChunk(load, "teams:members", reload)).resolves.toBe(mod);
    expect(load).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it("retries once before giving up on the network", async () => {
    const mod = { default: "Component" };
    const load = jest
      .fn()
      .mockRejectedValueOnce(new Error("Failed to fetch module"))
      .mockResolvedValue(mod);

    const promise = loadChunk(load, "teams:members", reload);
    await flush();

    await expect(promise).resolves.toBe(mod);
    expect(load).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads once when both attempts fail and records the route key", async () => {
    const load = jest.fn().mockRejectedValue(new Error("404"));

    loadChunk(load, "teams:members", reload);
    await flush();

    expect(load).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(getReloadFlag("teams:members"))).toBe("1");
  });

  it("allows one reload attempt for each independently failing route", async () => {
    for (const [index, recoveryKey] of ["teams:members", "teams:groups"].entries()) {
      loadChunk(jest.fn().mockRejectedValue(new Error("404")), recoveryKey, reload);
      await flush();

      expect(reload).toHaveBeenCalledTimes(index + 1);
      expect(window.sessionStorage.getItem(getReloadFlag(recoveryKey))).toBe("1");
    }
  });

  it("never settles while the reload is in flight", async () => {
    const load = jest.fn().mockRejectedValue(new Error("404"));
    const settled = jest.fn();

    void loadChunk(load, "teams:members", reload).then(settled, settled);
    await flush();

    // Settling here would flash the error boundary before navigation.
    expect(settled).not.toHaveBeenCalled();
  });

  it("rethrows when the same nested route fails after reload", async () => {
    const error = new Error("members chunk still 404");
    const failingMembersLoad = jest.fn().mockRejectedValue(error);

    loadChunk(failingMembersLoad, "teams:members", reload);
    await flush();
    expect(reload).toHaveBeenCalledTimes(1);

    // The parent Teams route succeeds after reload. Its success must not clear
    // the failed Members route's recovery marker.
    await loadChunk(
      jest.fn().mockResolvedValue({ default: "Teams shell" }),
      "app:teams-and-services",
      reload,
    );
    expect(window.sessionStorage.getItem(getReloadFlag("teams:members"))).toBe("1");

    const caught = loadChunk(failingMembersLoad, "teams:members", reload).catch(
      (caughtError: unknown) => caughtError,
    );
    await flush();

    await expect(caught).resolves.toBe(error);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not let an unrelated successful import reset another route's guard", async () => {
    const error = new Error("members chunk still 404");
    const failingMembersLoad = jest.fn().mockRejectedValue(error);

    loadChunk(failingMembersLoad, "teams:members", reload);
    await flush();
    await loadChunk(
      jest.fn().mockResolvedValue({ default: "Groups" }),
      "teams:groups",
      reload,
    );

    const caught = loadChunk(failingMembersLoad, "teams:members", reload).catch(
      (caughtError: unknown) => caughtError,
    );
    await flush();

    await expect(caught).resolves.toBe(error);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem(getReloadFlag("teams:members"))).toBe("1");
  });

  it("clears only that route's guard after it loads successfully", async () => {
    window.sessionStorage.setItem(getReloadFlag("teams:members"), "1");
    window.sessionStorage.setItem(getReloadFlag("teams:groups"), "1");

    await loadChunk(
      jest.fn().mockResolvedValue({ default: "Members" }),
      "teams:members",
      reload,
    );

    expect(window.sessionStorage.getItem(getReloadFlag("teams:members"))).toBeNull();
    expect(window.sessionStorage.getItem(getReloadFlag("teams:groups"))).toBe("1");
  });

  it("fails safely when sessionStorage is unavailable", async () => {
    const getItem = jest
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    const setItem = jest
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    const error = new Error("404");
    const load = jest.fn().mockRejectedValue(error);

    const caught = loadChunk(load, "teams:members", reload).catch(
      (caughtError: unknown) => caughtError,
    );
    await flush();

    await expect(caught).resolves.toBe(error);
    expect(load).toHaveBeenCalledTimes(2);
    expect(reload).not.toHaveBeenCalled();

    getItem.mockRestore();
    setItem.mockRestore();
  });
});
