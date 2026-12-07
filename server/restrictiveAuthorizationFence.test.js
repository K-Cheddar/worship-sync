import assert from "node:assert/strict";
import test from "node:test";
import { createRestrictiveAuthorizationFenceCoordinator } from "./restrictiveAuthorizationFence.js";
import {
  buildAuthorizationOutboxEvent,
  buildMembershipAuthorizationRecord,
  buildTrustedDeviceAuthorizationRecord,
} from "./authorizationRevisions.js";

const makeFirestore = () => {
  const records = new Map();
  const docRef = (collection, id) => ({
    id,
    path: collection + "/" + id,
    get: async () => {
      const value = records.get(collection + "/" + id);
      return { exists: value !== undefined, data: () => value };
    },
  });
  const db = {
    records,
    collection(name) {
      return {
        doc(id) {
          const ref = docRef(name, id);
          return { ...ref, get: ref.get };
        },
      };
    },
    async runTransaction(callback) {
      const writes = [];
      const result = await callback({
        get: async (ref) => {
          const value = records.get(ref.path);
          return { exists: value !== undefined, data: () => value };
        },
        set: (ref, value) => writes.push(() => records.set(ref.path, value)),
        update: (ref, value) => writes.push(() => records.set(ref.path, {
          ...records.get(ref.path),
          ...value,
        })),
      });
      writes.forEach((write) => write());
      return result;
    },
  };
  return db;
};

const makeRealtimeDatabase = () => {
  const records = new Map();
  return {
    records,
    ref(path) {
      return {
        get: async () => ({ val: () => records.get(path) ?? null }),
        remove: async () => records.delete(path),
        transaction: async (update) => {
          const current = records.get(path) ?? null;
          const next = update(current);
          if (next === undefined) return { committed: false, snapshot: { val: () => current } };
          if (next === null) records.delete(path);
          else records.set(path, next);
          return { committed: true, snapshot: { val: () => next } };
        },
      };
    },
  };
};

const makeMembershipEvent = (revision) => {
  const membership = {
    membershipId: "church-a_user-a",
    churchId: "church-a",
    userId: "user-a",
    status: "active",
    permissionsRevision: revision,
  };
  return buildAuthorizationOutboxEvent({
    kind: "membership",
    churchId: membership.churchId,
    subjectId: membership.membershipId,
    revision,
    record: buildMembershipAuthorizationRecord({ membership }),
  });
};

const setup = (loadAuthorizationEvent) => {
  const db = makeFirestore();
  const rtdb = makeRealtimeDatabase();
  let now = Date.parse("2026-12-06T00:00:00.000Z");
  const coordinator = createRestrictiveAuthorizationFenceCoordinator({
    getFirestore: () => db,
    getRealtimeDatabase: () => rtdb,
    loadAuthorizationEvent,
    now: () => now,
    leaseMs: 10,
  });
  return { db, rtdb, coordinator, advance: (milliseconds) => { now += milliseconds; } };
};

const membershipScope = {
  kind: "membership",
  churchId: "church-a",
  subjectId: "church-a_user-a",
};

test("a successful pre-fence blocks token issuance until current authority is reconciled", async () => {
  const currentEvent = makeMembershipEvent(1);
  const { rtdb, coordinator } = setup(async () => currentEvent);
  const operation = await coordinator.begin(membershipScope);

  assert.equal(rtdb.records.get("authorization/restrictiveFences/membership/church-a_user-a").active, true);
  await assert.rejects(coordinator.assertClear([membershipScope]), { code: "AUTHORIZATION_UNAVAILABLE" });

  assert.equal(await coordinator.recoverOperation(operation, { force: true }), true);
  assert.equal(rtdb.records.get(currentEvent.path).permissionsRevision, 1);
  assert.equal(rtdb.records.has("authorization/restrictiveFences/membership/church-a_user-a"), false);
  await coordinator.assertClear([membershipScope]);
});

test("trusted-device fences share one durable operation across church scopes", async () => {
  const churchA = { kind: "trustedDevice", churchId: "church-a", subjectId: "device-shared" };
  const churchB = { kind: "trustedDevice", churchId: "church-b", subjectId: "device-shared" };
  const device = { userId: "user-a", authorizationRevision: 1 };
  const currentEvent = buildAuthorizationOutboxEvent({
    kind: "trustedDevice",
    churchId: churchA.churchId,
    subjectId: churchA.subjectId,
    revision: 1,
    record: buildTrustedDeviceAuthorizationRecord({ deviceId: churchA.subjectId, device }),
  });
  const { coordinator } = setup(async () => currentEvent);

  const operation = await coordinator.begin(churchA);
  assert.equal(coordinator.scopeKeyFor(churchA), coordinator.scopeKeyFor(churchB));
  await assert.rejects(coordinator.assertClear([churchB]), { code: "AUTHORIZATION_UNAVAILABLE" });
  await assert.rejects(coordinator.begin(churchB), { code: "AUTHORIZATION_UNAVAILABLE" });

  assert.equal(await coordinator.recoverOperation(operation, { force: true }), true);
  await coordinator.assertClear([churchB]);
});

test("outbox completion applies the latest Firestore authority before clearing the matching fence", async () => {
  let currentEvent = makeMembershipEvent(1);
  const { db, rtdb, coordinator } = setup(async () => currentEvent);
  const operation = await coordinator.begin(membershipScope);
  const proposedEvent = makeMembershipEvent(2);
  const transactionResult = await db.runTransaction(async (transaction) => {
    const operationRef = await coordinator.getForTransaction(transaction, db, operation);
    return coordinator.commitInTransaction(transaction, operation, operationRef, proposedEvent);
  });
  currentEvent = makeMembershipEvent(3);

  assert.equal(await coordinator.finalizeEvent(transactionResult), true);
  assert.equal(rtdb.records.get(currentEvent.path).permissionsRevision, 3);
  assert.equal(rtdb.records.has("authorization/restrictiveFences/membership/church-a_user-a"), false);
  const state = db.records.get("authorizationFenceOperations/" + operation.scopeKey);
  assert.equal(state.status, "delivered");
  assert.equal(state.eventId, proposedEvent.eventId);
});

test("a delayed event cannot clear a different newer fence operation", async () => {
  const currentEvent = makeMembershipEvent(1);
  const { db, rtdb, coordinator } = setup(async () => currentEvent);
  const operation = await coordinator.begin(membershipScope);
  const proposedEvent = makeMembershipEvent(2);
  const event = await db.runTransaction(async (transaction) => {
    const operationRef = await coordinator.getForTransaction(transaction, db, operation);
    return coordinator.commitInTransaction(transaction, operation, operationRef, proposedEvent);
  });
  rtdb.records.set("authorization/restrictiveFences/membership/church-a_user-a", {
    active: true, operationId: "newer-operation",
  });

  assert.equal(await coordinator.finalizeEvent(event), false);
  assert.equal(rtdb.records.get("authorization/restrictiveFences/membership/church-a_user-a").operationId, "newer-operation");
  assert.equal(db.records.get("authorizationFenceOperations/" + operation.scopeKey).status, "committed");
});

test("a process interruption after fencing is recovered from current authority", async () => {
  let currentEvent = makeMembershipEvent(2);
  const { db, rtdb, coordinator, advance } = setup(async () => currentEvent);
  const operation = await coordinator.begin(membershipScope);
  currentEvent = makeMembershipEvent(3);
  advance(20);

  assert.equal(await coordinator.recoverOperation(operation), true);
  assert.equal(rtdb.records.get(currentEvent.path).permissionsRevision, 3);
  assert.equal(rtdb.records.has("authorization/restrictiveFences/membership/church-a_user-a"), false);
  assert.equal(db.records.get("authorizationFenceOperations/" + operation.scopeKey).status, "aborted");
});
