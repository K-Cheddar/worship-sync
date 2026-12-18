import {
  clearRestrictedAuthorizationLease,
  isRestrictedAuthorizationLeaseFresh,
  storeRestrictedAuthorizationLease,
} from "./restrictedAuthorizationLease";

const scope = { capability: "teams" as const, churchId: "church-1", subjectId: "human:user-1" };
const approvedCacheWindowMs = 24 * 60 * 60 * 1000;

describe("restricted authorization leases", () => {
  const realNow = Date.now;
  let localNow = 1_800_000_000_000;

  beforeEach(() => {
    window.localStorage.clear();
    localNow = 1_800_000_000_000;
    Date.now = () => localNow;
  });

  afterEach(() => {
    Date.now = realNow;
    window.localStorage.clear();
  });

  it("honors a server-issued 24-hour expiry using the server-time offset", () => {
    const serverNow = 2_000_000_000_000;
    expect(storeRestrictedAuthorizationLease(scope, {
      capability: "teams",
      churchId: scope.churchId,
      serverNow,
      leaseExpiresAt: serverNow + approvedCacheWindowMs,
    })).toBe(true);

    expect(isRestrictedAuthorizationLeaseFresh(scope)).toBe(true);
    localNow += approvedCacheWindowMs - 1;
    expect(isRestrictedAuthorizationLeaseFresh(scope)).toBe(true);
    localNow += 1;
    expect(isRestrictedAuthorizationLeaseFresh(scope)).toBe(false);
  });

  it("rejects a clock rollback and a lease for another user", () => {
    expect(storeRestrictedAuthorizationLease(scope, {
      capability: "teams",
      churchId: scope.churchId,
      serverNow: localNow,
      leaseExpiresAt: localNow + approvedCacheWindowMs,
    })).toBe(true);
    localNow -= 1;
    expect(isRestrictedAuthorizationLeaseFresh(scope)).toBe(false);
    expect(isRestrictedAuthorizationLeaseFresh({ ...scope, subjectId: "human:user-2" })).toBe(false);
  });

  it("clears a confirmed-denial lease", () => {
    storeRestrictedAuthorizationLease(scope, {
      capability: "teams",
      churchId: scope.churchId,
      serverNow: localNow,
      leaseExpiresAt: localNow + approvedCacheWindowMs,
    });
    clearRestrictedAuthorizationLease(scope);
    expect(isRestrictedAuthorizationLeaseFresh(scope)).toBe(false);
  });
});
