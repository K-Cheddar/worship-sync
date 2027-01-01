import test from "node:test";
import assert from "node:assert/strict";
import { claimManualPublishedScheduleEmail, releaseManualPublishedScheduleEmail } from "./publishedScheduleManualDeliveryFence.js";

const makeFirestore = (seed) => {
  const rows = new Map(Object.entries(seed));
  const snapshot = (row) => ({ exists: Boolean(row), data: () => row && { ...row } });
  const makeQuery = (collectionName, filters = [], limit = 500) => ({
    collectionName,
    filters,
    where(field, operator, value) { return makeQuery(collectionName, [...filters, { field, operator, value }], limit); },
    limit(value) { return makeQuery(collectionName, filters, value); },
  });
  const db = {
    rows,
    collection(collectionName) {
      return {
        ...makeQuery(collectionName),
        doc(id) { return { collectionName, id }; },
      };
    },
    async runTransaction(operation) {
      return operation({
        async get(ref) {
          if (Array.isArray(ref.filters)) {
            const docs = [...rows.values()]
              .filter((row) => ref.filters.every((filter) => row[filter.field] === filter.value))
              .slice(0, ref.limit)
              .map((row) => ({ data: () => ({ ...row }) }));
            return { docs, size: docs.length };
          }
          return snapshot(rows.get(ref.id));
        },
        set(ref, value, options = {}) {
          const current = rows.get(ref.id) || { actionId: ref.id };
          rows.set(ref.id, options.merge ? { ...current, ...value } : { ...value });
        },
      });
    },
  };
  return db;
};

test("manual schedule sends fence the automatic action and release it for ledger reconciliation", async () => {
  const now = () => new Date("2026-11-30T16:00:00.000Z");
  const db = makeFirestore({ "action-1": {
    actionId: "action-1", state: "pending", enabled: true,
    dueAt: now().toISOString(), nextAttemptAt: now().toISOString(),
  } });
  const args = {
    db,
    collections: { teamSchedulingActions: "actions", notificationIntents: "intents" },
    actionId: "action-1",
    actorUid: "leader-1",
    httpError: (statusCode, message) => Object.assign(new Error(message), { statusCode }),
    now,
  };
  const claim = await claimManualPublishedScheduleEmail(args);
  assert.ok(claim?.claimToken);
  const claimed = db.rows.get("action-1");
  assert.equal(claimed.state, "claimed");
  assert.equal(claimed.claimOwner, "manual_schedule_send:leader-1");
  assert.equal(claimed.manualDeliveryInProgress.claimToken, claim.claimToken);
  await assert.rejects(claimManualPublishedScheduleEmail(args), { statusCode: 409 });

  await releaseManualPublishedScheduleEmail({ db, claim, now });
  const released = db.rows.get("action-1");
  assert.equal(released.state, "pending");
  assert.equal(released.enabled, true);
  assert.equal(released.manualDeliveryInProgress, null);
  assert.equal(released.result.lifecycle, "manual_schedule_delivery_reconciliation");
});

test("an expired interrupted manual send is parked for review before automatic delivery can resume", async () => {
  const now = () => new Date("2026-11-30T16:00:00.000Z");
  const db = makeFirestore({ "action-2": {
    actionId: "action-2", state: "claimed", enabled: true,
    claimToken: "interrupted-token", claimExpiresAt: "2026-11-30T15:59:00.000Z",
    manualDeliveryInProgress: { claimToken: "interrupted-token", startedAt: "2026-11-30T15:30:00.000Z" },
  } });
  const args = {
    db,
    collections: { teamSchedulingActions: "actions", notificationIntents: "intents" },
    actionId: "action-2",
    actorUid: "leader-1",
    httpError: (statusCode, message) => Object.assign(new Error(message), { statusCode }),
    now,
  };

  await assert.rejects(claimManualPublishedScheduleEmail(args), {
    statusCode: 409,
    message: /Review delivery history before sending again/,
  });
  const reviewed = db.rows.get("action-2");
  assert.equal(reviewed.state, "review_required");
  assert.equal(reviewed.enabled, false);
  assert.equal(reviewed.manualDeliveryInProgress, null);
  assert.ok(reviewed.manualDeliveryReviewRequiredAt);
  assert.match(reviewed.lastError, /prior manual schedule email may have stopped/i);
  assert.equal(await claimManualPublishedScheduleEmail(args), null,
    "a later explicit manual send remains available after the operator reviews history");
});

test("an uncertain manual provider or ledger result parks the automatic action for review", async () => {
  const now = () => new Date("2026-11-30T16:00:00.000Z");
  const db = makeFirestore({ "action-3": {
    actionId: "action-3", state: "pending", enabled: true,
    dueAt: now().toISOString(), nextAttemptAt: now().toISOString(),
  } });
  const claim = await claimManualPublishedScheduleEmail({
    db,
    collections: { teamSchedulingActions: "actions", notificationIntents: "intents" },
    actionId: "action-3",
    actorUid: "leader-1",
    httpError: (statusCode, message) => Object.assign(new Error(message), { statusCode }),
    now,
  });

  await releaseManualPublishedScheduleEmail({ db, claim, reviewRequired: true, now });
  const reviewed = db.rows.get("action-3");
  assert.equal(reviewed.state, "review_required");
  assert.equal(reviewed.enabled, false);
  assert.equal(reviewed.manualDeliveryInProgress, null);
  assert.equal(reviewed.result.lifecycle, "manual_schedule_delivery_review_required");
  assert.match(reviewed.lastError, /Review delivery history/);
  assert.equal(await claimManualPublishedScheduleEmail({
    db,
    collections: { teamSchedulingActions: "actions", notificationIntents: "intents" },
    actionId: "action-3",
    actorUid: "leader-1",
    httpError: (statusCode, message) => Object.assign(new Error(message), { statusCode }),
    now,
  }), null, "automatic delivery cannot resume while manual delivery evidence is uncertain");
});
