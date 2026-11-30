import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  acceptScheduleAssignmentEmail,
  claimScheduleAssignmentEmail,
  isScheduleAssignmentCoverageAccepted,
  rearmSuppressedScheduleAssignmentEmailForManual,
  scheduleAssignmentEmailIdentity,
} from "./scheduleAssignmentEmailDelivery.js";

const hashValue = (value) => createHash("sha256").update(String(value)).digest("hex");

const createMemoryFirestore = () => {
  const documents = new Map();
  let previousTransaction = Promise.resolve();
  const makeRef = (collection, id) => ({
    collection, id,
    async get() {
      const value = documents.get(`${collection}/${id}`);
      return { exists: value !== undefined, id, data: () => value && structuredClone(value) };
    },
    async set(value, options = {}) {
      const key = `${collection}/${id}`;
      documents.set(key, options.merge ? { ...(documents.get(key) || {}), ...structuredClone(value) } : structuredClone(value));
    },
    async create(value) {
      const key = `${collection}/${id}`;
      if (documents.has(key)) throw new Error("already exists");
      documents.set(key, structuredClone(value));
    },
  });
  return {
    collection: (collection) => ({ doc: (id) => makeRef(collection, id) }),
    async runTransaction(operation) {
      const prior = previousTransaction;
      let release;
      previousTransaction = new Promise((resolve) => { release = resolve; });
      await prior;
      try {
        const writes = [];
        const transaction = {
          get: async (ref) => {
            const value = documents.get(`${ref.collection}/${ref.id}`);
            return { exists: value !== undefined, id: ref.id, data: () => value && structuredClone(value) };
          },
          set: (ref, value, options = {}) => writes.push({ kind: "set", ref, value, options }),
          create: (ref, value) => writes.push({ kind: "create", ref, value }),
        };
        const result = await operation(transaction);
        for (const write of writes) {
          const key = `${write.ref.collection}/${write.ref.id}`;
          if (write.kind === "create" && documents.has(key)) throw new Error("already exists");
          documents.set(key, write.kind === "set" && write.options.merge
            ? { ...(documents.get(key) || {}), ...structuredClone(write.value) }
            : structuredClone(write.value));
        }
        return result;
      } finally {
        release();
      }
    },
  };
};

const makeIntent = (overrides = {}) => ({
  churchId: "church",
  scheduleId: "schedule",
  recipientEmail: "volunteer@example.com",
  recipientId: "member",
  status: "ready",
  attemptCount: 0,
  ...overrides,
});

const makeCoverage = (db, id = "slot") => [{
  ref: db.collection("notificationDeliveries").doc(id),
  id,
  deliveryKey: `schedule.assigned:${id}`,
  occurrenceId: "service",
  cellKey: "position::0",
}];

const timestamp = () => "2026-11-30T12:00:00.000Z";
const now = () => new Date(timestamp());

test("overlapping manual or automatic claims cannot both acquire the same assignment slot", async () => {
  const db = createMemoryFirestore();
  const coverageRows = makeCoverage(db);
  const firstRef = db.collection("notificationIntents").doc("first");
  const secondRef = db.collection("notificationIntents").doc("second");
  await firstRef.set(makeIntent());
  await secondRef.set(makeIntent());

  const claim = (ref, claimToken) => claimScheduleAssignmentEmail({ db, ref, coverageRows,
    recipientId: "member", claimToken, timestamp, now, leaseMs: 60_000 });
  const results = await Promise.all([claim(firstRef, "claim-one"), claim(secondRef, "claim-two")]);

  assert.equal(results.filter((row) => row.terminal === "claimed").length, 1);
  assert.equal(results.filter((row) => row.terminal === "in_progress").length, 1);
  const coverage = await coverageRows[0].ref.get();
  assert.equal(coverage.data().status, "sending");
});

test("a late provider acceptance repairs an expired uncertain intent and assignment coverage", async () => {
  const db = createMemoryFirestore();
  const ref = db.collection("notificationIntents").doc("intent");
  const coverageRows = makeCoverage(db);
  await ref.set(makeIntent({ status: "sending", claimToken: "original-claim",
    sendLeaseExpiresAt: "2026-11-30T11:59:00.000Z", assignmentCoverage: [{ id: "slot" }] }));
  await coverageRows[0].ref.set({ status: "sending", claimToken: "original-claim" });

  const recovery = await claimScheduleAssignmentEmail({ db, ref, coverageRows,
    recipientId: "member", claimToken: "replacement-claim", timestamp, now });
  assert.equal(recovery.terminal, "review");
  assert.equal((await ref.get()).data().status, "unknown");
  assert.equal((await coverageRows[0].ref.get()).data().status, "unknown");

  const accepted = await acceptScheduleAssignmentEmail({ db, ref, coverageRows, recipientId: "member",
    claimToken: "original-claim", providerMessageId: "provider-123", timestamp });
  assert.equal(accepted, true);
  const intent = (await ref.get()).data();
  const coverage = (await coverageRows[0].ref.get()).data();
  assert.equal(intent.status, "sent");
  assert.equal(intent.providerMessageId, "provider-123");
  assert.equal(coverage.status, "sent");
  assert.deepEqual(coverage.acceptedMembers, ["member"]);
});

test("manual authorization can rearm only pre-dispatch suppression", async () => {
  const db = createMemoryFirestore();
  const ref = db.collection("notificationIntents").doc("intent");
  await ref.set(makeIntent({ status: "suppressed", suppressionReason: "schedule_unpublished" }));
  const rearmed = await rearmSuppressedScheduleAssignmentEmailForManual({ db, ref,
    deliveryAuthorization: { kind: "manual", actorUid: "leader" }, timestamp, now });
  assert.equal(rearmed, true);
  assert.equal((await ref.get()).data().status, "ready");

  await ref.set(makeIntent({ status: "suppressed", suppressionReason: "assignment_coverage_already_accepted" }));
  const acceptedCoverageRearmed = await rearmSuppressedScheduleAssignmentEmailForManual({ db, ref,
    deliveryAuthorization: { kind: "manual", actorUid: "leader" }, timestamp, now });
  assert.equal(acceptedCoverageRearmed, false);
  assert.equal((await ref.get()).data().status, "suppressed");
});

test("manual recovery retries only a provider-rejected request inside its safe retry window", async () => {
  const db = createMemoryFirestore();
  const ref = db.collection("notificationIntents").doc("intent");
  await ref.set(makeIntent({ status: "suppressed", suppressionReason: "schedule_unpublished",
    providerDispatchClaimedAt: "2026-11-30T11:58:00.000Z", failureClassification: "provider_rejected_retryable",
    safeToRetryUntil: "2026-12-01T11:59:00.000Z", attemptCount: 1 }));
  const retryable = await rearmSuppressedScheduleAssignmentEmailForManual({ db, ref,
    deliveryAuthorization: { kind: "manual", actorUid: "leader" }, timestamp, now });
  assert.equal(retryable, true);
  assert.equal((await ref.get()).data().status, "retryable_failure");

  await ref.set(makeIntent({ status: "suppressed", suppressionReason: "schedule_unpublished",
    providerDispatchClaimedAt: "2026-11-30T11:58:00.000Z", failureClassification: "provider_rejected_retryable",
    safeToRetryUntil: "2026-11-30T11:59:00.000Z", attemptCount: 1 }));
  const expired = await rearmSuppressedScheduleAssignmentEmailForManual({ db, ref,
    deliveryAuthorization: { kind: "manual", actorUid: "leader" }, timestamp, now });
  assert.equal(expired, false);
  assert.equal((await ref.get()).data().status, "review_required");

  await ref.set(makeIntent({ status: "suppressed", suppressionReason: "schedule_unpublished",
    providerDispatchClaimedAt: "2026-11-30T11:58:00.000Z", failureClassification: "provider_outcome_uncertain",
    safeToRetryUntil: "2026-12-01T11:59:00.000Z", attemptCount: 1 }));
  const uncertain = await rearmSuppressedScheduleAssignmentEmailForManual({ db, ref,
    deliveryAuthorization: { kind: "manual", actorUid: "leader" }, timestamp, now });
  assert.equal(uncertain, false);
  assert.equal((await ref.get()).data().status, "review_required");
});

test("partial coverage sends only uncovered slots and holder identity follows assignment changes", async () => {
  const db = createMemoryFirestore();
  const firstCoverage = makeCoverage(db, "first-slot")[0];
  const secondCoverage = makeCoverage(db, "second-slot")[0];
  await firstCoverage.ref.set({ status: "sent", recipientId: "member", acceptedMembers: ["member"] });
  const ref = db.collection("notificationIntents").doc("expanded-intent");
  await ref.set(makeIntent());

  const claimed = await claimScheduleAssignmentEmail({ db, ref,
    coverageRows: [firstCoverage, secondCoverage], recipientId: "member",
    claimToken: "partial-claim", timestamp, now });
  assert.equal(claimed.terminal, "claimed");
  assert.deepEqual(claimed.toSendRows.map((row) => row.id), ["second-slot"]);
  assert.equal(isScheduleAssignmentCoverageAccepted((await firstCoverage.ref.get()).data(), "member"), true);
  assert.equal(isScheduleAssignmentCoverageAccepted((await firstCoverage.ref.get()).data(), "new-holder"), false);
  assert.equal(isScheduleAssignmentCoverageAccepted({ status: "sent" }, "legacy-holder"), true,
    "legacy ledger rows remain historical acceptance evidence");

  const oldIdentity = scheduleAssignmentEmailIdentity({ churchId: "church", scheduleId: "schedule",
    memberId: "old-holder", email: "shared@example.com", slots: [{ occurrenceId: "service", cellKey: "position::0" }], hashValue });
  const newIdentity = scheduleAssignmentEmailIdentity({ churchId: "church", scheduleId: "schedule",
    memberId: "new-holder", email: "shared@example.com", slots: [{ occurrenceId: "service", cellKey: "position::0" }], hashValue });
  assert.notEqual(oldIdentity.intentId, newIdentity.intentId,
    "shared addresses retain separate member identities when a slot changes holders");
});
