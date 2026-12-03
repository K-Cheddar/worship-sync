import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import twilio from "twilio";
import { createSmsDeliveryReconciler } from "./smsDeliveryAttempts.js";
import { createSmsStatusWebhookHandler } from "./smsStatusWebhook.js";
import { normalizeTwilioStatus, validateTwilioWebhookSignature, twilioStatusCallbackUrlForRequest } from "./smsProvider.js";
import { replacementVacancyClaimId, replacementVacancyGeneration } from "./replacementInvitationIdentity.js";

const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const copy = (value) => value ? structuredClone(value) : null;
const fixture = (transactional) => {
  const intent = { intentId: "i", churchId: "c", memberId: "m", recipientId: "r", sourceId: "r", batchId: "b", attemptId: "a", status: "sending", sendStartedAt: "2020-01-01", approvedByUid: "operator", approvalSnapshot: { approvalVersion: "approval-v1", expiresAt: Date.now() + 60_000 } };
  const attempt = { attemptId: "a", churchId: "c", memberId: "m", recipientId: "r", sourceId: "r", notificationIntentId: "i", phoneNumberSnapshot: "+14155550123", senderPhoneNumberSnapshot: "+14155550999", providerAccountId: `AC${"1".repeat(32)}`, callbackToken: "a".repeat(64), status: "pending", providerCallStarted: true };
  const docs = new Map([["notificationIntents/i", copy(intent)], ["smsDeliveryAttempts/a", copy(attempt)]]);
  const versions = new Map();
  const hooks = { beforeCommit: null, beforeWrite: null, beforeRead: null, retries: 0 };
  const put = (key, value) => { docs.set(key, copy(value)); versions.set(key, (versions.get(key) || 0) + 1); };
  const getDoc = async (collection, id) => {
    if (hooks.beforeRead) await hooks.beforeRead(collection, id);
    return copy(docs.get(`${collection}/${id}`));
  };
  const setDoc = async (collection, id, value) => {
    if (hooks.beforeWrite) await hooks.beforeWrite(collection, id, value);
    const key = `${collection}/${id}`; put(key, { ...docs.get(key), ...value });
  };
  // Optimistic MVCC: transactions overlap, stage writes, validate *all* reads,
  // retry conflicts, and publish atomically. This is deliberately not serial.
  const db = {
    collection: (collection) => ({ doc: (id) => `${collection}/${id}` }),
    async runTransaction(callback) {
      for (let count = 0; count < 20; count++) {
        const reads = new Map(); const writes = []; let writing = false;
        const result = await callback({
          async get(key) {
            assert.equal(writing, false, "Firestore disallows reads after writes");
            if (hooks.beforeRead) {
              const [collection, id] = key.split("/");
              await hooks.beforeRead(collection, id);
            }
            reads.set(key, versions.get(key) || 0);
            const value = copy(docs.get(key));
            return { exists: Boolean(value), data: () => value };
          },
          set(key, patch) { writing = true; writes.push([key, patch]); },
        });
        if (hooks.beforeCommit) await hooks.beforeCommit();
        if ([...reads].some(([key, version]) => (versions.get(key) || 0) !== version)) { hooks.retries++; continue; }
        for (const [key, patch] of writes) put(key, { ...docs.get(key), ...patch });
        return result;
      }
      throw new Error("retry limit");
    },
  };
  const deps = { getDoc, setDoc, requireFirestore: () => transactional ? db : null, nowIso: () => "2026-10-12T12:00:00.000Z" };
  const reconcile = createSmsDeliveryReconciler(deps);
  const recovery = () => reconcile({ churchId: "c", intentId: "i", attemptId: "a", recovery: true, expectedIntent: copy(intent), isStaleSending: () => true, update: { status: "pending", outcome: "unknown" } });
  const accepted = (status = "accepted") => reconcile({ churchId: "c", intentId: "i", attemptId: "a", update: { providerMessageId: "SM1", status, outcome: "confirmed" } });
  const response = () => ({ statusCode: 200, status(value) { this.statusCode = value; return this; }, json(value) { this.payload = value; return this; } });
  const base = "https://worshipsync.net/api/webhooks/twilio/sms-status?configured=1";
  const url = `${base}&attempt=a&correlation=${attempt.callbackToken}`;
  const handler = createSmsStatusWebhookHandler({ ...deps,
    queryDocs: async (_collection, filters) => [...docs.values()].filter((v) => filters.every((f) => v[f.field] === f.value)),
    validateSignature: validateTwilioWebhookSignature, normalizeStatus: normalizeTwilioStatus,
    getAuthTokenForAccount: (accountSid) => accountSid === attempt.providerAccountId ? "secret" : "",
    getCallbackUrl: (req) => twilioStatusCallbackUrlForRequest(base, req),
  });
  const callback = async (status, { callbackUrl = url, body = {}, signature } = {}) => {
    const params = { MessageSid: "SM1", MessageStatus: status, To: attempt.phoneNumberSnapshot,
      From: attempt.senderPhoneNumberSnapshot, AccountSid: attempt.providerAccountId, ...body };
    const res = response();
    await handler({ originalUrl: new URL(callbackUrl).pathname + new URL(callbackUrl).search, headers: { "x-twilio-signature": signature || twilio.getExpectedTwilioSignature("secret", callbackUrl, params) }, body: params }, res);
    return res;
  };
  return { docs, intent, attempt, hooks, put, reconcile, recovery, accepted, callback, url, base };
};

for (const transactional of [false, true]) {
  const mode = transactional ? "optimistic transactions" : "memory";
  test(`accepted availability SMS reconciliation updates its durable purpose fence (${mode})`, async () => {
    const h = fixture(transactional);
    h.put("notificationIntents/i", { ...h.intent, sourceType: "team_intake_recipient",
      intentType: "availability_request", sourceId: "recipient-a", formId: "form-a", recipientId: "recipient-a", channel: "sms" });
    h.put("smsDeliveryAttempts/a", { ...h.attempt, sourceId: "recipient-a", sourceType: "team_intake_recipient",
      intentType: "availability_request", formId: "form-a", recipientId: "recipient-a" });
    await h.accepted();
    const fenceId = createHash("sha256").update("c|availability-sms-fence|form-a|recipient-a|availability_request").digest("hex");
    assert.equal(h.docs.get(`notificationDeliveryFences/${fenceId}`)?.status, "accepted", JSON.stringify([...h.docs.entries()]));
    assert.equal(h.docs.get(`notificationDeliveryFences/${fenceId}`).attemptId, "a");
  });

  test(`late SMS receipts preserve expired and canceled replacement invitation states (${mode})`, async () => {
    const hashValue = (value) => createHash("sha256").update(String(value)).digest("hex");
    const makeReplacement = (replacementState, expiresAt) => {
      const h = fixture(transactional);
      const scheduleId = "replacement-schedule";
      const occurrenceId = "replacement-occurrence";
      const cellKey = "position::0";
      const schedule = {
        scheduleId, churchId: "c", published: true,
        occurrences: [{ occurrenceId, startsAt: "2027-01-01T12:00:00.000Z" }],
        assignments: { [occurrenceId]: { [cellKey]: { primaryMemberId: "original-member" } } },
        responses: { [occurrenceId]: { [cellKey]: {
          memberId: "original-member", response: "declined", respondedAt: "2026-10-01T12:00:00.000Z",
        } } },
      };
      const vacancyGeneration = replacementVacancyGeneration({ schedule, occurrenceId, cellKey, hashValue });
      const claimId = replacementVacancyClaimId({ churchId: "c", scheduleId, occurrenceId, cellKey, hashValue });
      const intent = {
        ...h.intent, intentType: "replacement_request", sourceId: scheduleId,
        occurrenceId, cellKey, originalMemberId: "original-member", vacancyGeneration,
        vacancyClaimId: claimId, expiresAt, replacementState,
      };
      h.put("notificationIntents/i", intent);
      h.put("smsDeliveryAttempts/a", { ...h.attempt, sourceId: scheduleId,
        scheduleId, occurrenceId, cellKey, intentType: "replacement_request" });
      h.put(`teamSchedules/${scheduleId}`, schedule);
      h.put(`notificationBatches/${claimId}`, {
        churchId: "c", scheduleId, occurrenceId, cellKey, memberId: "m", intentId: "i",
        vacancyGeneration, status: "active",
      });
      return { h, claimId };
    };

    const expired = makeReplacement("preparation", "2026-10-12T11:59:00.000Z");
    assert.equal((await expired.h.callback("delivered")).statusCode, 200);
    assert.equal(expired.h.docs.get("notificationIntents/i").status, "sent",
      "the provider receipt remains durable even after the invitation expires");
    assert.equal(expired.h.docs.get("notificationIntents/i").replacementState, "expired");
    assert.equal(expired.h.docs.get("notificationIntents/i").replacementStateReason, "sms_provider_receipt_after_expiry");
    assert.equal(expired.h.docs.get(`notificationBatches/${expired.claimId}`).status, "released");

    const canceled = makeReplacement("canceled", "2026-10-13T12:00:00.000Z");
    canceled.h.put(`notificationBatches/${canceled.claimId}`, {
      ...canceled.h.docs.get(`notificationBatches/${canceled.claimId}`), status: "released", releasedAt: "2026-10-12T11:59:00.000Z",
    });
    assert.equal((await canceled.h.callback("delivered")).statusCode, 200);
    assert.equal(canceled.h.docs.get("notificationIntents/i").status, "sent");
    assert.equal(canceled.h.docs.get("notificationIntents/i").replacementState, "canceled",
      "a late provider receipt cannot reopen a leader-canceled invitation");
  });

  test(`confirmed evidence repairs intent and survives later exceptions (${mode})`, async () => {
    const h = fixture(transactional);
    h.put("smsDeliveryAttempts/a", { ...h.attempt, providerMessageId: "SM1", outcome: "confirmed", status: "delivered", deliveredAt: "earlier" });
    await h.recovery();
    await h.reconcile({ attemptId: "a", churchId: "c", intentId: "i", update: { outcome: "unknown", status: "pending" } });
    assert.equal(h.docs.get("notificationIntents/i").status, "sent");
    assert.equal(h.docs.get("smsDeliveryAttempts/a").status, "delivered");
    assert.equal(h.docs.get("smsDeliveryAttempts/a").deliveredAt, "earlier");
    assert.equal(h.docs.get("smsDeliveryAttempts/a").providerMessageId, "SM1");
  });
  test(`early signed callback, timeout, concurrent callbacks and recovery converge (${mode})`, async () => {
    const h = fixture(transactional);
    await h.recovery();
    assert.equal(h.docs.get("notificationIntents/i").status, "unknown");
    await Promise.all([h.callback("sent"), h.callback("delivered"), h.recovery(), h.recovery()]);
    assert.equal(h.docs.get("notificationIntents/i").status, "sent");
    assert.equal(h.docs.get("smsDeliveryAttempts/a").status, "delivered");
    assert.equal(h.docs.get("smsDeliveryAttempts/a").outcome, "confirmed");
    assert.equal((await h.callback("delivered")).payload.updated, false);
    await h.accepted();
    assert.equal(h.docs.get("smsDeliveryAttempts/a").status, "delivered");
  });
  test(`recovery marks an explicitly never-started attempt not sent and keeps valid approval (${mode})`, async () => {
    const h = fixture(transactional);
    h.put("smsDeliveryAttempts/a", { ...h.attempt, providerCallStarted: false });
    await h.recovery();
    const recoveredIntent = h.docs.get("notificationIntents/i");
    const recoveredAttempt = h.docs.get("smsDeliveryAttempts/a");
    assert.equal(recoveredIntent.status, "preview");
    assert.equal(recoveredIntent.outcome, "not_sent");
    assert.equal(recoveredIntent.approvalSnapshot.approvalVersion, "approval-v1");
    assert.equal(recoveredAttempt.status, "failed");
    assert.equal(recoveredAttempt.outcome, "not_sent");
  });
  test(`recovery of a missing attempt record remains uncertain (${mode})`, async () => {
    const h = fixture(transactional);
    h.docs.delete("smsDeliveryAttempts/a");
    await h.recovery();
    const recoveredIntent = h.docs.get("notificationIntents/i");
    assert.equal(recoveredIntent.status, "unknown");
    assert.equal(recoveredIntent.outcome, "unknown");
    assert.equal(recoveredIntent.approvalSnapshot.approvalVersion, "approval-v1");
  });
  test(`recovery with an unreadable attempt record fails closed (${mode})`, async () => {
    const h = fixture(transactional);
    h.hooks.beforeRead = async (collection) => {
      if (collection === "smsDeliveryAttempts") throw new Error("attempt store unavailable");
    };
    await assert.rejects(h.recovery(), /attempt store unavailable/);
    assert.equal(h.docs.get("notificationIntents/i").status, "sending");
    assert.equal(h.docs.get("notificationIntents/i").outcome, undefined);
  });
  test(`a not-sent report without a persisted false provider-start marker stays uncertain (${mode})`, async () => {
    for (const marker of ["missing", true]) {
      const h = fixture(transactional);
      if (marker === "missing") {
        h.docs.delete("smsDeliveryAttempts/a");
      } else {
        h.put("smsDeliveryAttempts/a", { ...h.attempt, providerCallStarted: marker });
      }
      await h.reconcile({ churchId: "c", intentId: "i", attemptId: "a", update: { status: "failed", outcome: "not_sent" } });
      assert.equal(h.docs.get("notificationIntents/i").status, "unknown");
      assert.equal(h.docs.get("notificationIntents/i").outcome, "unknown");
      if (marker === true) assert.equal(h.docs.get("smsDeliveryAttempts/a").outcome, "unknown");
    }
  });
  test(`legacy attempt without a provider-start marker stays uncertain (${mode})`, async () => {
    const h = fixture(transactional);
    const legacyAttempt = { ...h.attempt };
    delete legacyAttempt.providerCallStarted;
    h.put("smsDeliveryAttempts/a", legacyAttempt);
    await h.recovery();
    assert.equal(h.docs.get("notificationIntents/i").status, "unknown");
    assert.equal(h.docs.get("smsDeliveryAttempts/a").outcome, "unknown");
  });
  test(`wrong owners, SID and correlation cannot mutate state (${mode})`, async () => {
    const h = fixture(transactional);
    for (const params of [ { churchId: "foreign", intentId: "i", attemptId: "a" }, { churchId: "c", intentId: "foreign", attemptId: "a" }, { churchId: "c", intentId: "i", attemptId: "missing" } ]) {
      assert.equal((await h.reconcile({ ...params, update: { outcome: "unknown" } })).ignored, true);
    }
    assert.equal((await h.callback("sent", { signature: "forged" })).statusCode, 403);
    assert.equal((await h.callback("sent", { callbackUrl: h.url.replace("correlation=" + "a".repeat(64), "correlation=" + "b".repeat(64)) })).payload.ignored, true);
    assert.equal((await h.callback("sent", { body: { To: "+14155550999" } })).payload.ignored, true);
    assert.equal((await h.callback("sent", { body: { AccountSid: `AC${"2".repeat(32)}` } })).statusCode, 403);
    assert.equal((await h.callback("mystery")).payload.ignored, true);
    assert.equal(h.docs.get("smsDeliveryAttempts/a").status, "pending");
    await h.accepted();
    assert.equal((await h.callback("delivered", { body: { MessageSid: "SMforeign" } })).payload.ignored, true);
    assert.equal(h.docs.get("smsDeliveryAttempts/a").providerMessageId, "SM1");
  });
  test(`legacy, deleted, unmatched and older attempts stay isolated (${mode})`, async () => {
    const h = fixture(transactional);
    const legacy = { ...h.attempt }; delete legacy.callbackToken;
    h.put("smsDeliveryAttempts/a", legacy);
    assert.equal((await h.callback("sent")).payload.ignored, true);
    assert.equal((await h.callback("sent", { callbackUrl: h.base })).payload.ignored, true);
    h.put("smsDeliveryAttempts/a", { ...legacy, providerMessageId: "SM1" });
    assert.equal((await h.callback("undelivered", { callbackUrl: h.base })).statusCode, 200);
    assert.equal(h.docs.get("notificationIntents/i").status, "sent");
    h.put("notificationIntents/i", { ...h.intent, attemptId: "later", status: "sending" });
    await h.callback("delivered", { callbackUrl: h.base });
    assert.equal(h.docs.get("notificationIntents/i").attemptId, "later");
    assert.equal(h.docs.get("notificationIntents/i").status, "sending");
    assert.equal(h.docs.get("notificationIntents/i").providerAcceptedAttemptId, "a");
    h.docs.delete("smsDeliveryAttempts/a");
    assert.equal((await h.callback("sent")).payload.ignored, true);
  });
  test(`legacy interrupted intent without attempt stays unknown (${mode})`, async () => {
    const h = fixture(transactional); delete h.intent.attemptId;
    h.put("notificationIntents/i", h.intent);
    await h.reconcile({ churchId: "c", intentId: "i", recovery: true, expectedIntent: h.intent, isStaleSending: () => true, update: { outcome: "unknown" } });
    assert.equal(h.docs.get("notificationIntents/i").status, "unknown");
  });
}

test("memory intent-write failure retains confirmed attempt checkpoint for recovery", async () => {
  const h = fixture(false);
  h.hooks.beforeWrite = async (collection) => { if (collection === "notificationIntents") throw new Error("database unavailable"); };
  await assert.rejects(h.accepted(), /database unavailable/);
  assert.equal(h.docs.get("notificationIntents/i").status, "sending");
  assert.equal(h.docs.get("smsDeliveryAttempts/a").providerMessageId, "SM1");
  h.hooks.beforeWrite = null;
  await h.recovery();
  assert.equal(h.docs.get("notificationIntents/i").status, "sent");
});

for (const competitor of ["send result", "callback"]) {
  test(`stale transaction read retries after a newer ${competitor} commits`, async () => {
    const h = fixture(true); const paused = deferred(); const release = deferred(); let first = true;
    h.hooks.beforeCommit = async () => { if (first) { first = false; paused.resolve(); await release.promise; } };
    const stale = h.recovery(); await paused.promise;
    if (competitor === "callback") await h.callback("delivered"); else await h.accepted();
    release.resolve(); await stale;
    assert.ok(h.hooks.retries >= 1);
    assert.equal(h.docs.get("notificationIntents/i").status, "sent");
    assert.equal(h.docs.get("smsDeliveryAttempts/a").outcome, "confirmed");
    assert.equal(h.docs.get("smsDeliveryAttempts/a").status, competitor === "callback" ? "delivered" : "accepted");
  });
}

test("simultaneously read callbacks retry conflict rather than overwrite terminal result", async () => {
  const h = fixture(true); const paused = deferred(); const release = deferred(); let first = true;
  h.hooks.beforeCommit = async () => { if (first) { first = false; paused.resolve(); await release.promise; } };
  const sent = h.callback("sent"); await paused.promise;
  await h.callback("delivered"); release.resolve(); await sent;
  assert.ok(h.hooks.retries >= 1);
  assert.equal(h.docs.get("smsDeliveryAttempts/a").status, "delivered");
});


for (const transactional of [false, true]) {
  test(`confirmed acceptance survives a later rejection handler (${transactional ? "transaction" : "memory"})`, async () => {
    const h = fixture(transactional);
    await h.accepted();
    await h.reconcile({ churchId: "c", intentId: "i", attemptId: "a", update: { status: "failed", outcome: "failed", failureCode: "21609" } });
    assert.equal(h.docs.get("smsDeliveryAttempts/a").status, "accepted");
    assert.equal(h.docs.get("smsDeliveryAttempts/a").outcome, "confirmed");
  });
  test(`competing recoveries converge and wrong recovery owner is ignored (${transactional ? "transaction" : "memory"})`, async () => {
    const h = fixture(transactional);
    assert.equal((await h.reconcile({ churchId: "c", intentId: "i", attemptId: "a", recovery: true, expectedIntent: { ...h.intent, approvedByUid: "other" }, isStaleSending: () => true })).ignored, true);
    await Promise.all([h.recovery(), h.recovery()]);
    if (transactional) assert.ok(h.hooks.retries >= 1);
    assert.equal(h.docs.get("notificationIntents/i").status, "unknown");
    assert.equal(h.docs.get("smsDeliveryAttempts/a").outcome, "unknown");
  });
}

test("failed transaction commits neither acceptance nor intent and can reconcile on retry", async () => {
  const h = fixture(true);
  h.hooks.beforeCommit = async () => { throw new Error("Firestore unavailable"); };
  await assert.rejects(h.accepted(), /Firestore unavailable/);
  assert.equal(h.docs.get("smsDeliveryAttempts/a").providerMessageId, undefined);
  assert.equal(h.docs.get("notificationIntents/i").status, "sending");
  h.hooks.beforeCommit = null;
  await h.accepted();
  assert.equal(h.docs.get("notificationIntents/i").status, "sent");
});


for (const transactional of [false, true]) {
  test(`callback with foreign persisted ownership is ignored (${transactional ? "transaction" : "memory"})`, async () => {
    for (const mismatch of [{ churchId: "other" }, { memberId: "other" }, { sourceId: "other" }, { recipientId: "other" }]) {
      const h = fixture(transactional);
      h.put("notificationIntents/i", { ...h.intent, ...mismatch });
      assert.equal((await h.callback("delivered")).payload.ignored, true);
      assert.equal(h.docs.get("smsDeliveryAttempts/a").providerMessageId, undefined);
    }
  });
}
