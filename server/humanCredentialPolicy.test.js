import assert from "node:assert/strict";
import test from "node:test";
import {
  getHumanCredentialCookieMaxAge,
  getHumanCredentialLifetime,
  nextHumanCredentialActivity,
} from "./humanCredentialPolicy.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const policy = { idleTtlMs: 7 * DAY, absoluteTtlMs: 30 * DAY };
const stamp = (time) => new Date(time).toISOString();

test("legacy credentials use creation time for idle and absolute expiration", () => {
  const createdAt = Date.UTC(2026, 0, 1);
  assert.equal(getHumanCredentialLifetime({ createdAt: stamp(createdAt) }, {
    ...policy,
    now: createdAt + 6 * DAY,
  }).usedLegacyActivityBaseline, true);
  assert.equal(getHumanCredentialLifetime({ createdAt: stamp(createdAt) }, {
    ...policy,
    now: createdAt + 7 * DAY,
  }).reason, "idle-expired");
  assert.equal(getHumanCredentialLifetime({ createdAt: stamp(createdAt) }, {
    ...policy,
    now: createdAt + 30 * DAY,
  }).reason, "absolute-expired");
});

test("activity renews only after the throttle interval and never extends absolute expiry", () => {
  const createdAt = Date.UTC(2026, 0, 1);
  const credential = {
    createdAt: stamp(createdAt),
    lastActivityAt: stamp(createdAt + 6 * DAY),
  };
  assert.equal(nextHumanCredentialActivity(credential, {
    ...policy,
    now: createdAt + 6 * DAY + HOUR - 1,
  }).shouldWrite, false);
  const renewed = nextHumanCredentialActivity(credential, {
    ...policy,
    now: createdAt + 6 * DAY + HOUR,
  });
  assert.equal(renewed.shouldWrite, true);
  assert.equal(renewed.lifetime.absoluteExpiresAtMs, createdAt + 30 * DAY);
  assert.equal(renewed.lifetime.idleExpiresAtMs, createdAt + 13 * DAY + HOUR);
});

test("activity after idle or absolute expiration cannot renew the credential", () => {
  const createdAt = Date.UTC(2026, 0, 1);
  const created = stamp(createdAt);
  assert.equal(nextHumanCredentialActivity({ createdAt: created }, {
    ...policy,
    now: createdAt + 7 * DAY,
  }).shouldWrite, false);
  assert.equal(nextHumanCredentialActivity({ createdAt: created, lastActivityAt: stamp(createdAt + 29 * DAY) }, {
    ...policy,
    now: createdAt + 30 * DAY,
  }).shouldWrite, false);
});

test("concurrent or clock-skewed activity cannot move the recorded timestamp backward", () => {
  const createdAt = Date.UTC(2026, 0, 1);
  const lastActivityAt = stamp(createdAt + 2 * HOUR);
  const result = nextHumanCredentialActivity({
    createdAt: stamp(createdAt),
    lastActivityAt,
  }, {
    ...policy,
    now: createdAt + HOUR,
    renewalIntervalMs: 30 * 60 * 1000,
  });
  assert.equal(result.lastActivityAt, lastActivityAt);
});

test("cookie max age stops at the earlier idle or absolute boundary", () => {
  const createdAt = Date.UTC(2026, 0, 1);
  const now = createdAt + 29 * DAY;
  assert.equal(getHumanCredentialCookieMaxAge({
    createdAt: stamp(createdAt),
    lastActivityAt: stamp(now),
  }, { ...policy, now }), DAY);
});
