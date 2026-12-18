import { act, renderHook } from "@testing-library/react";
import {
  RESTRICTED_AUTHORIZATION_LEASE_EVENT,
  storeRestrictedAuthorizationLease,
} from "../utils/restrictedAuthorizationLease";
import { useRestrictedAuthorizationLease } from "./useRestrictedAuthorizationLease";

const scope = { capability: "services" as const, churchId: "church-1", subjectId: "human:user-1" };
const cacheWindowMs = 24 * 60 * 60 * 1000;

describe("useRestrictedAuthorizationLease", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-12-04T15:00:00.000Z"));
    window.localStorage.clear();
  });

  afterEach(() => {
    jest.useRealTimers();
    window.localStorage.clear();
  });

  it("clears restricted state as soon as the server-issued expiry arrives", () => {
    const serverNow = Date.now();
    storeRestrictedAuthorizationLease(scope, {
      capability: "services",
      churchId: scope.churchId,
      serverNow,
      leaseExpiresAt: serverNow + cacheWindowMs,
    });
    const onExpired = jest.fn();
    const { result } = renderHook(() => useRestrictedAuthorizationLease(scope, onExpired));
    expect(result.current.authorizationFresh).toBe(true);

    act(() => jest.advanceTimersByTime(cacheWindowMs));
    expect(result.current.authorizationFresh).toBe(false);
    expect(onExpired).toHaveBeenCalledTimes(1);
  });

  it("renews the expiry from the shared authorization event", () => {
    const serverNow = Date.now();
    storeRestrictedAuthorizationLease(scope, {
      capability: "services",
      churchId: scope.churchId,
      serverNow,
      leaseExpiresAt: serverNow + cacheWindowMs,
    });
    const onExpired = jest.fn();
    const { result } = renderHook(() => useRestrictedAuthorizationLease(scope, onExpired));

    act(() => jest.advanceTimersByTime(cacheWindowMs - 1));
    const renewedAt = Date.now();
    act(() => window.dispatchEvent(new CustomEvent(RESTRICTED_AUTHORIZATION_LEASE_EVENT, {
      detail: {
        capability: "services",
        churchId: "church-1",
        serverNow: renewedAt,
        leaseExpiresAt: renewedAt + cacheWindowMs,
      },
    })));
    act(() => jest.advanceTimersByTime(2));
    expect(result.current.authorizationFresh).toBe(true);
    expect(onExpired).not.toHaveBeenCalled();
  });
});
