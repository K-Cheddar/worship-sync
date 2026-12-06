import test from "node:test";
import assert from "node:assert/strict";
import { createAuthorizationOutboxWorker } from "./authorizationOutboxWorker.js";
import {
  buildAuthorizationOutboxEvent,
  buildMembershipAuthorizationRecord,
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
          assert.equal(field, "status");
          assert.equal(operator, "==");
          return {
            startAfter() { return this; },
            limit(limit) {
              return { get: async () => {
                const docs = [...records.entries()]
                  .filter(([, item]) => item.status === value)
                  .slice(0, limit)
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

test("recovery scan delivers a pending event left by an interrupted process", async () => {
  const event = makeEvent(1);
  const db = makeFirestore({ [event.eventId]: event });
  const rtdb = makeRtdb();
  const worker = createAuthorizationOutboxWorker({ getFirestore: () => db, getRealtimeDatabase: () => rtdb });

  assert.deepEqual(await worker.runOnce(), { scanned: 1, delivered: 1 });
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
