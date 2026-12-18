export type RestrictedCacheCapability = "teams" | "services";

export type RestrictedAuthorizationScope = {
  capability: RestrictedCacheCapability;
  churchId: string;
  subjectId: string;
};

export type RestrictedAuthorizationLease = {
  capability: RestrictedCacheCapability;
  churchId: string;
  serverNow: number;
  leaseExpiresAt: number;
};

type StoredLease = RestrictedAuthorizationLease & {
  serverTimeOffsetMs: number;
  checkedAtLocal: number;
  latestServerNow: number;
};

export const RESTRICTED_AUTHORIZATION_LEASE_EVENT = "worshipsync:authorization-lease";

const storageKey = ({ capability, churchId, subjectId }: RestrictedAuthorizationScope) =>
  `worshipsync:authorization-lease:${capability}:${churchId}:${subjectId}`;

const getStorage = () => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

const readStoredLease = (scope: RestrictedAuthorizationScope): StoredLease | null => {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const parsed = JSON.parse(storage.getItem(storageKey(scope)) || "null") as StoredLease | null;
    if (
      !parsed ||
      parsed.capability !== scope.capability ||
      parsed.churchId !== scope.churchId ||
      !Number.isSafeInteger(parsed.serverNow) ||
      !Number.isSafeInteger(parsed.leaseExpiresAt) ||
      !Number.isFinite(parsed.serverTimeOffsetMs) ||
      !Number.isSafeInteger(parsed.checkedAtLocal) ||
      !Number.isSafeInteger(parsed.latestServerNow)
    ) return null;
    return parsed;
  } catch {
    return null;
  }
};

export const storeRestrictedAuthorizationLease = (
  scope: RestrictedAuthorizationScope,
  lease: RestrictedAuthorizationLease,
) => {
  if (
    lease.capability !== scope.capability ||
    lease.churchId !== scope.churchId ||
    !Number.isSafeInteger(lease.serverNow) ||
    !Number.isSafeInteger(lease.leaseExpiresAt) ||
    lease.leaseExpiresAt <= lease.serverNow
  ) return false;

  const localNow = Date.now();
  const stored: StoredLease = {
    ...lease,
    serverTimeOffsetMs: lease.serverNow - localNow,
    checkedAtLocal: localNow,
    latestServerNow: lease.serverNow,
  };
  const storage = getStorage();
  if (!storage) return false;
  try {
    storage.setItem(storageKey(scope), JSON.stringify(stored));
    return true;
  } catch {
    return false;
  }
};

export const isRestrictedAuthorizationLeaseFresh = (
  scope: RestrictedAuthorizationScope,
  localNow = Date.now(),
) => {
  const stored = readStoredLease(scope);
  if (!stored || localNow < stored.checkedAtLocal) return false;
  const estimatedServerNow = localNow + stored.serverTimeOffsetMs;
  if (!Number.isFinite(estimatedServerNow) || estimatedServerNow < stored.latestServerNow) {
    return false;
  }
  const next = { ...stored, latestServerNow: Math.floor(estimatedServerNow) };
  try {
    getStorage()?.setItem(storageKey(scope), JSON.stringify(next));
  } catch {
    // A read-only cache can still honor the lease in memory for this check.
  }
  return estimatedServerNow < stored.leaseExpiresAt;
};

export const hasRestrictedAuthorizationLease = (scope: RestrictedAuthorizationScope) =>
  readStoredLease(scope) !== null;

export const getRestrictedAuthorizationLeaseExpiryLocal = (
  scope: RestrictedAuthorizationScope,
) => {
  const stored = readStoredLease(scope);
  if (!stored) return null;
  const expiry = stored.leaseExpiresAt - stored.serverTimeOffsetMs;
  return Number.isFinite(expiry) ? expiry : null;
};

export const clearRestrictedAuthorizationLease = (scope: RestrictedAuthorizationScope) => {
  try {
    getStorage()?.removeItem(storageKey(scope));
  } catch {
    // Storage cleanup should not break access-denial handling.
  }
};

export const publishRestrictedAuthorizationLease = (detail: RestrictedAuthorizationLease) => {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(RESTRICTED_AUTHORIZATION_LEASE_EVENT, { detail }));
};

export const publishAuthorizationLeaseFromResponse = (response: Response) => {
  if (typeof window === "undefined") return;
  const headers = response?.headers;
  if (!headers || typeof headers.get !== "function") return;
  const capability = headers.get("X-WorshipSync-Authorization-Capability");
  const churchId = headers.get("X-WorshipSync-Authorization-Church");
  const serverNow = Number(headers.get("X-WorshipSync-Authorization-Server-Time"));
  const leaseExpiresAt = Number(headers.get("X-WorshipSync-Authorization-Expires-At"));
  if (
    (capability !== "teams" && capability !== "services") ||
    !churchId ||
    !Number.isSafeInteger(serverNow) ||
    !Number.isSafeInteger(leaseExpiresAt)
  ) return;
  const detail: RestrictedAuthorizationLease = {
    capability,
    churchId,
    serverNow,
    leaseExpiresAt,
  };
  publishRestrictedAuthorizationLease(detail);
};
