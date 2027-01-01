import {
  isAuthenticatedSessionExpected,
  notifyAuthError,
  registerAuthErrorHandler,
  registerAuthRecoveryHandler,
  requestAuthRecovery,
  setAuthenticatedSessionExpected,
  getAuthenticatedSessionGeneration,
  invalidateAuthenticatedSessionGeneration,
} from "./authErrorBus";

describe("authErrorBus", () => {
  afterEach(() => setAuthenticatedSessionExpected(false));

  it("tracks whether the current UI expects an authenticated session", () => {
    expect(isAuthenticatedSessionExpected()).toBe(false);
    setAuthenticatedSessionExpected(true);
    expect(isAuthenticatedSessionExpected()).toBe(true);
  });

  it("invokes every registered handler on notifyAuthError", () => {
    const a = jest.fn();
    const b = jest.fn();
    const unsubA = registerAuthErrorHandler(a);
    const unsubB = registerAuthErrorHandler(b);

    notifyAuthError();

    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);

    unsubA();
    unsubB();
  });

  it("stops calling a handler after it unsubscribes", () => {
    const handler = jest.fn();
    const unsubscribe = registerAuthErrorHandler(handler);

    notifyAuthError();
    unsubscribe();
    notifyAuthError();

    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("isolates a throwing handler from the others", () => {
    const throwing = jest.fn(() => {
      throw new Error("boom");
    });
    const healthy = jest.fn();
    const unsub1 = registerAuthErrorHandler(throwing);
    const unsub2 = registerAuthErrorHandler(healthy);

    expect(() => notifyAuthError()).not.toThrow();
    expect(healthy).toHaveBeenCalledTimes(1);

    unsub1();
    unsub2();
  });

  it("returns true when a recovery handler restores the session", async () => {
    const failing = jest.fn(() => {
      throw new Error("nope");
    });
    const healthy = jest.fn(() => Promise.resolve(true));
    const unsub1 = registerAuthRecoveryHandler(failing);
    const unsub2 = registerAuthRecoveryHandler(healthy);

    await expect(requestAuthRecovery()).resolves.toBe(true);
    expect(failing).toHaveBeenCalledTimes(1);
    expect(healthy).toHaveBeenCalledTimes(1);

    unsub1();
    unsub2();
  });

  it("returns false when no recovery handler can restore the session", async () => {
    const handler = jest.fn(() => false);
    const unsubscribe = registerAuthRecoveryHandler(handler);

    await expect(requestAuthRecovery()).resolves.toBe(false);
    expect(handler).toHaveBeenCalledTimes(1);

    unsubscribe();
  });

  it("gives a same-account sign-in a new generation after sign-out", () => {
    const first = setAuthenticatedSessionExpected(true, "human:u1:church-1:main:device-1");
    invalidateAuthenticatedSessionGeneration();
    setAuthenticatedSessionExpected(false);
    const signedInAgain = setAuthenticatedSessionExpected(true, "human:u1:church-1:main:device-1");

    expect(getAuthenticatedSessionGeneration()).toBe(signedInAgain);
    expect(signedInAgain).toBeGreaterThan(first);
  });
});
