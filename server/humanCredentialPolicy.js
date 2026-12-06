export const HUMAN_CREDENTIAL_ACTIVITY_RENEWAL_INTERVAL_MS = 60 * 60 * 1000;

const parsedTime = (value) => {
  const time = new Date(value || "").getTime();
  return Number.isFinite(time) && time > 0 ? time : null;
};

/**
 * Resolves server-authoritative credential lifetime. Missing activity metadata
 * uses creation time as its baseline so legacy records never receive a fresh
 * idle or absolute lifetime merely because they are being migrated.
 */
export const getHumanCredentialLifetime = (
  credential,
  { now = Date.now(), idleTtlMs, absoluteTtlMs },
) => {
  const createdAtMs = parsedTime(credential?.createdAt);
  if (!createdAtMs || !Number.isFinite(idleTtlMs) || idleTtlMs <= 0 ||
      !Number.isFinite(absoluteTtlMs) || absoluteTtlMs <= 0) {
    return { valid: false, reason: "invalid-lifetime" };
  }

  const absoluteExpiresAtMs = createdAtMs + absoluteTtlMs;
  const storedActivityAtMs = parsedTime(credential?.lastActivityAt);
  const lastActivityAtMs = storedActivityAtMs || createdAtMs;
  const idleExpiresAtMs = Math.min(
    lastActivityAtMs + idleTtlMs,
    absoluteExpiresAtMs,
  );
  const valid = now < absoluteExpiresAtMs && now < idleExpiresAtMs;

  return {
    valid,
    reason: valid ? null : now >= absoluteExpiresAtMs ? "absolute-expired" : "idle-expired",
    createdAtMs,
    lastActivityAtMs,
    idleExpiresAtMs,
    absoluteExpiresAtMs,
    remainingMs: Math.max(0, Math.min(idleExpiresAtMs, absoluteExpiresAtMs) - now),
    usedLegacyActivityBaseline: storedActivityAtMs === null,
  };
};

/** Activity writes are globally throttled per credential and never move time backward. */
export const nextHumanCredentialActivity = (
  credential,
  { now = Date.now(), activityAt = now, idleTtlMs, absoluteTtlMs,
    renewalIntervalMs = HUMAN_CREDENTIAL_ACTIVITY_RENEWAL_INTERVAL_MS },
) => {
  const lifetime = getHumanCredentialLifetime(credential, {
    now,
    idleTtlMs,
    absoluteTtlMs,
  });
  if (!lifetime.valid) return { shouldWrite: false, lifetime };

  const nextActivityAtMs = Math.max(activityAt, lifetime.lastActivityAtMs);
  if (nextActivityAtMs - lifetime.lastActivityAtMs < renewalIntervalMs) {
    return {
      shouldWrite: false,
      lastActivityAt: credential?.lastActivityAt || new Date(lifetime.lastActivityAtMs).toISOString(),
      lifetime,
    };
  }

  return {
    shouldWrite: true,
    lastActivityAt: new Date(nextActivityAtMs).toISOString(),
    lifetime: {
      ...lifetime,
      lastActivityAtMs: nextActivityAtMs,
      idleExpiresAtMs: Math.min(nextActivityAtMs + idleTtlMs, lifetime.absoluteExpiresAtMs),
    },
  };
};

export const getHumanCredentialCookieMaxAge = (
  credential,
  { now = Date.now(), idleTtlMs, absoluteTtlMs },
) => getHumanCredentialLifetime(credential, {
  now,
  idleTtlMs,
  absoluteTtlMs,
}).remainingMs;
