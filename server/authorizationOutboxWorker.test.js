import test from "node:test";
import assert from "node:assert/strict";
import { createAuthorizationOutboxWorker } from "./authorizationOutboxWorker.js";
import {
  buildAuthorizationOutboxEvent,
  buildMembershipAuthorizationRecord,
  buildTrustedDeviceAuthorizationRecord,
} from "./authorizationRevisions.js";

const makeFirestore = (initial = {}) => {
  const records = new Map(Object.entries(initial));
  const ref = (id) => ({ id, path: `authorizationOutbox/${id}` });
  const db = {
    records,
    collection(name) {
      assert.equal(name, "authorizationOutbox");
      return {
        doc: ref,
        where(field, operator, value) {
        const filters = [{ field, operator, value }];
        const orders = [];
        let cursor = null;
        return {
          where(nextField, nextOperator, nextValue) {
            filters.push({ field: nextField, operator: nextOperator, value: nextValue });
            return this;
          },
          orderBy(nextField, direction) {
            orders.push({ field: nextField, direction });
            return this;
          },
          startAfter(document) {
            cursor = document?.id || null;
            return this;
          },
          limit(limit) {
            return { get: async () => {
              const matches = [...records.entries()]
                .filter(([, item]) => filters.every((filter) => {
                  const actual = item[filter.field];
                  if (filter.operator === "==") return actual === filter.value;
                  if (filter.operator === "<=") return actual <= filter.value;
                  return false;
                }))
                .sort((left, right) => {
                  for (const order of orders) {
                    const compared = String(left[1][order.field] || "")
                      .localeCompare(String(right[1][order.field] || ""));
                    if (compared) return order.direction === "desc" ? -compared : compared;
                  }
                  return left[0].localeCompare(right[0]);
                });
              const cursorIndex = cursor
                ? matches.findIndex(([id]) => id === cursor)
                : -1;
              const docs = matches
                .slice(cursorIndex + 1, cursorIndex + 1 + limit)
                .map(([id, data]) => ({ id, data: () => data }));
              return { docs, empty: docs.length === 0, size: docs.length };
            } };
          },
        };
        },
      };
    },
    async runTransaction(callback) {
      const writes = [];
      const transaction = {
        get: async (documentRef) => {
          const data = records.get(documentRef.id);
          return { exists: Boolean(data), data: () => data };
        },
        update: (documentRef, changes) => writes.push(() => records.set(
          documentRef.id, { ...records.get(documentRef.id), ...changes },
        )),
      };
      const result = await callback(transaction);
      writes.forEach((apply) => apply());
      return result;
    },
  };
  return db;
};

const makeEvent = (revision, createdAt = "2026-12-01T00:00:00.000Z") => {
  const membership = {
    membershipId: "church-a_user-1",
    churchId: "church-a",
    userId: "user-1",
    status: "active",
    permissionsRevision: revision,
  };
  return buildAuthorizationOutboxEvent({
    kind: "membership",
    churchId: membership.churchId,
    subjectId: membership.membershipId,
    revision,
    record: buildMembershipAuthorizationRecord({ membership, updatedAt: createdAt }),
    createdAt,
  });
};

const makeRtdb = (initial = {}, onTransaction = null) => {
  const records = new Map(Object.entries(initial));
  return {
    records,
    ref(path) {
      return {
        transaction: async (update) => {
          if (onTransaction) await onTransaction(path);
          const current = records.get(path) ?? null;
          const next = update(current);
          if (next === undefined) return { committed: false, snapshot: { val: () => current } };
          records.set(path, next);
          return { committed: true, snapshot: { val: () => next } };
        },
      };
    },
  };
};

test("outbox worker propagates a revision idempotently", async () => {
  const event = makeEvent(1);
  const db = makeFirestore({ [event.eventId]: event });
  const rtdb = makeRtdb();
  const worker = createAuthorizationOutboxWorker({ getFirestore: () => db, getRealtimeDatabase: () => rtdb });

  assert.equal(await worker.processEvent(event.eventId), "delivered");
  assert.equal(rtdb.records.get(event.path).permissionsRevision, 1);
  assert.equal(db.records.get(event.eventId).status, "delivered");
  assert.equal(await worker.processEvent(event.eventId), "not-claimed");
});

test("outbox retries failed cross-store delivery without marking it delivered", async () => {
  const event = makeEvent(1);
  const db = makeFirestore({ [event.eventId]: event });
  const rtdb = makeRtdb({}, async () => { throw new Error("emulator unavailable"); });
  const worker = createAuthorizationOutboxWorker({
    getFirestore: () => db,
    getRealtimeDatabase: () => rtdb,
    now: () => Date.parse("2026-12-06T00:00:00.000Z"),
  });

  assert.equal(await worker.processEvent(event.eventId), "retry");
  assert.equal(db.records.get(event.eventId).status, "pending");
  assert.equal(db.records.get(event.eventId).attempts, 1);
  assert.equal(db.records.get(event.eventId).lastErrorCode, "Error");
  assert.ok(new Date(db.records.get(event.eventId).nextAttemptAt).getTime() > Date.parse("2026-12-06T00:00:00.000Z"));
});

test("due-event queries deliver work left by an interrupted process", async () => {
  const event = makeEvent(1);
  const db = makeFirestore({ [event.eventId]: event });
  const rtdb = makeRtdb();
  const worker = createAuthorizationOutboxWorker({ getFirestore: () => db, getRealtimeDatabase: () => rtdb });

  assert.deepEqual(await worker.runOnce(), {
    scanned: 1,
    delivered: 1,
    retried: 0,
    blocked: 0,
    notClaimed: 0,
    pendingDue: 1,
    processingLeaseExpired: 0,
    restrictiveFencesScanned: 0,
    restrictiveFencesRecovered: 0,
  });
  assert.equal(db.records.get(event.eventId).status, "delivered");
  assert.equal(rtdb.records.get(event.path).permissionsRevision, 1);
});

test("a restrictive outbox event is not acknowledged when current-authority reconciliation cannot release its fence", async () => {
  const event = {
    ...makeEvent(2),
    restrictiveFenceOperationId: "operation-2",
    restrictiveFenceScopeKey: "scope-2",
    restrictiveFenceScope: {
      kind: "membership",
      churchId: "church-a",
      subjectId: "church-a_user-1",
    },
  };
  const db = makeFirestore({ [event.eventId]: event });
  const rtdb = makeRtdb();
  const worker = createAuthorizationOutboxWorker({
    getFirestore: () => db,
    getRealtimeDatabase: () => rtdb,
    finalizeRestrictiveFence: async () => false,
  });

  assert.equal(await worker.processEvent(event.eventId), "blocked");
  assert.equal(db.records.get(event.eventId).status, "blocked");
  assert.equal(db.records.get(event.eventId).blockReason, "restrictive_fence_reconciliation_failed");
  assert.equal(rtdb.records.get(event.path).permissionsRevision, 2);
});

test("recovery skips future retries and unexpired processing leases", async () => {
  const due = makeEvent(1);
  const future = { ...makeEvent(2), eventId: "future-event", nextAttemptAt: "2026-12-07T00:00:00.000Z" };
  const leased = { ...makeEvent(3), eventId: "leased-event", status: "processing", leaseUntil: "2026-12-07T00:00:00.000Z" };
  const db = makeFirestore({ [due.eventId]: due, [future.eventId]: future, [leased.eventId]: leased });
  const rtdb = makeRtdb();
  const worker = createAuthorizationOutboxWorker({
    getFirestore: () => db,
    getRealtimeDatabase: () => rtdb,
    now: () => Date.parse("2026-12-06T00:00:00.000Z"),
  });

  const metrics = await worker.runOnce();
  assert.equal(metrics.scanned, 1);
  assert.equal(db.records.get(future.eventId).status, "pending");
  assert.equal(db.records.get(leased.eventId).status, "processing");
  assert.equal(rtdb.records.has(due.path), true);
});

test("a timed-out RTDB delivery stays retryable and a later lease owns acknowledgement", async () => {
  const event = makeEvent(1);
  const db = makeFirestore({ [event.eventId]: event });
  let completeDelivery;
  const rtdb = makeRtdb({}, () => new Promise((resolve) => {
    completeDelivery = resolve;
  }));
  let now = Date.parse("2026-12-06T00:00:00.000Z");
  const worker = createAuthorizationOutboxWorker({
    getFirestore: () => db,
    getRealtimeDatabase: () => rtdb,
    now: () => now,
    deliveryTimeoutMs: 5,
    leaseMs: 10,
  });

  assert.equal(await worker.processEvent(event.eventId), "retry");
  const retried = db.records.get(event.eventId);
  assert.equal(retried.status, "pending");
  const timedOutLease = retried.leaseToken;
  assert.equal(timedOutLease, null);

  now += 2_000;
  rtdb.ref = (path) => ({
    transaction: async (update) => {
      const current = rtdb.records.get(path) ?? null;
      const next = update(current);
      if (next === undefined) return { committed: false };
      rtdb.records.set(path, next);
      return { committed: true };
    },
  });
  assert.equal(await worker.processEvent(event.eventId), "delivered");
  completeDelivery?.();
  assert.equal(db.records.get(event.eventId).status, "delivered");
  assert.equal(rtdb.records.get(event.path).permissionsRevision, 1);
});

test("delayed authorization events cannot overwrite a newer RTDB revision", async () => {
  const oldEvent = makeEvent(1);
  const newEvent = makeEvent(2);
  const db = makeFirestore({
    [oldEvent.eventId]: oldEvent,
    [newEvent.eventId]: newEvent,
  });
  const rtdb = makeRtdb();
  const worker = createAuthorizationOutboxWorker({ getFirestore: () => db, getRealtimeDatabase: () => rtdb });

  assert.equal(await worker.processEvent(newEvent.eventId), "delivered");
  assert.equal(await worker.processEvent(oldEvent.eventId), "superseded");
  assert.equal(rtdb.records.get(newEvent.path).permissionsRevision, 2);
  assert.equal(db.records.get(oldEvent.eventId).deliveryResult, "superseded");
});

test("outbox delivers a trusted-device revocation at its global fence path", async () => {
  const createdAt = "2026-12-06T00:00:00.000Z";
  const record = buildTrustedDeviceAuthorizationRecord({
    deviceId: "trusted-device-a",
    device: { userId: "user-a", revokedAt: createdAt, authorizationRevision: 2 },
    updatedAt: createdAt,
  });
  const event = buildAuthorizationOutboxEvent({
    kind: "trustedDevice",
    churchId: "church-a",
    subjectId: "trusted-device-a",
    revision: 2,
    record,
    createdAt,
  });
  const db = makeFirestore({ [event.eventId]: event });
  const rtdb = makeRtdb();
  const worker = createAuthorizationOutboxWorker({ getFirestore: () => db, getRealtimeDatabase: () => rtdb });

  assert.equal(event.path, "authorization/trustedDevices/trusted-device-a");
  assert.equal(await worker.processEvent(event.eventId), "delivered");
  assert.equal(rtdb.records.get(event.path).active, false);
  assert.equal(rtdb.records.get(event.path).revision, 2);
});
