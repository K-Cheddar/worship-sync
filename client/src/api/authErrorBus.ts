/**
 * Tiny framework-agnostic bus so the central API layer can announce a 401
 * (session expired / not authenticated) without importing React. The toast
 * provider registers a handler that surfaces the "refresh to continue" toast,
 * guaranteeing every action that 401s prompts a refresh — regardless of whether
 * the call site handles the error itself.
 */

type AuthErrorHandler = () => void;
type AuthRecoveryHandler = (
  expectedSessionOwner: string | null,
  expectedSessionGeneration: number,
) => boolean | Promise<boolean>;

const handlers = new Set<AuthErrorHandler>();
const recoveryHandlers = new Set<AuthRecoveryHandler>();
let authenticatedSessionExpected = false;
let authenticatedSessionOwner: string | null = null;
let authenticatedSessionGeneration = 0;

/**
 * Tracks whether the current UI bootstrap represents an authenticated app
 * session. Public and signed-out requests must never turn an arbitrary 401
 * into a global "sign in again" prompt.
 */
export const setAuthenticatedSessionExpected = (
  expected: boolean,
  owner: string | null = null,
) => {
  const nextOwner = expected ? owner : null;
  if (
    authenticatedSessionExpected !== expected ||
    authenticatedSessionOwner !== nextOwner
  ) authenticatedSessionGeneration += 1;
  authenticatedSessionExpected = expected;
  authenticatedSessionOwner = nextOwner;
  return authenticatedSessionGeneration;
};

/** Invalidate work already started by this session, even if its owner is unchanged. */
export const invalidateAuthenticatedSessionGeneration = () =>
  ++authenticatedSessionGeneration;

export const isAuthenticatedSessionExpected = () =>
  authenticatedSessionExpected;

/** Stable identity for binding an API recovery retry to its original account. */
export const getAuthenticatedSessionOwner = () => authenticatedSessionOwner;

/** Monotonic generation distinguishes a new login by the same account and device. */
export const getAuthenticatedSessionGeneration = () => authenticatedSessionGeneration;

/** Register a listener; returns an unsubscribe function. */
export const registerAuthErrorHandler = (handler: AuthErrorHandler) => {
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
};

/** Register a silent session recovery hook; returns an unsubscribe function. */
export const registerAuthRecoveryHandler = (handler: AuthRecoveryHandler) => {
  recoveryHandlers.add(handler);
  return () => {
    recoveryHandlers.delete(handler);
  };
};

/** Called by the API layer before surfacing a 401. */
export const requestAuthRecovery = async (
  expectedSessionOwner: string | null = authenticatedSessionOwner,
  expectedSessionGeneration = authenticatedSessionGeneration,
) => {
  if (
    expectedSessionGeneration !== authenticatedSessionGeneration ||
    expectedSessionOwner !== authenticatedSessionOwner
  ) return false;
  for (const handler of recoveryHandlers) {
    try {
      if (
        expectedSessionGeneration !== authenticatedSessionGeneration ||
        expectedSessionOwner !== authenticatedSessionOwner
      ) return false;
      if (await handler(expectedSessionOwner, expectedSessionGeneration)) return true;
    } catch {
      // Recovery is best-effort; a failed handler should not mask the API error.
    }
  }
  return false;
};

/** Called by the API layer when a request fails with 401 Unauthorized. */
export const notifyAuthError = () => {
  handlers.forEach((handler) => {
    try {
      handler();
    } catch {
      // A misbehaving handler must not break the API call's error path.
    }
  });
};
