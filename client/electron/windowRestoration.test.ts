import { scheduleOwnedWindowRestoration } from "./windowRestoration";

describe("scheduleOwnedWindowRestoration", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("restores only while its original controller is current and open", () => {
    const owner = { id: "first" };
    let currentOwner: typeof owner | null = owner;
    let isShuttingDown = false;
    const restore = jest.fn();

    scheduleOwnedWindowRestoration(
      owner,
      (candidate) => currentOwner === candidate,
      () => isShuttingDown,
      restore,
    );
    currentOwner = { id: "replacement" };
    jest.advanceTimersByTime(500);
    expect(restore).not.toHaveBeenCalled();

    currentOwner = owner;
    scheduleOwnedWindowRestoration(
      owner,
      (candidate) => currentOwner === candidate,
      () => isShuttingDown,
      restore,
    );
    isShuttingDown = true;
    jest.advanceTimersByTime(500);
    expect(restore).not.toHaveBeenCalled();
  });

  it("cancels work when the owner is disposed and allows a cancelled close", () => {
    const owner = { id: "controller" };
    let isCurrent = true;
    let isShuttingDown = false;
    const restore = jest.fn();
    const cancel = scheduleOwnedWindowRestoration(
      owner,
      () => isCurrent,
      () => isShuttingDown,
      restore,
    );
    cancel();
    jest.advanceTimersByTime(500);
    expect(restore).not.toHaveBeenCalled();

    isCurrent = true;
    // The caller has not committed shutdown, and the original owner remains current.
    isShuttingDown = false;
    scheduleOwnedWindowRestoration(owner, () => isCurrent, () => isShuttingDown, restore);
    jest.advanceTimersByTime(500);
    expect(restore).toHaveBeenCalledWith(owner);
  });
});
