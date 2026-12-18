import { randomUUID } from "node:crypto";
import { compareAuthorizationRecordRevision } from "./authorizationRevisions.js";

const asTime = (value) => {
  const parsed = new Date(value || "").getTime();
  return Number.isFinite(parsed) ? parsed : 0;
};

const safeErrorCode = (error) =>
  String(error?.code || error?.name || "delivery_failed").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);

export const createAuthorizationOutboxWorker = ({
  getFirestore,
  getRealtimeDatabase,
  logger = () => {},
  now = () => Date.now(),
  batchSize = 25,
  pollIntervalMs = 10_000,
  leaseMs = 30_000,
  deliveryTimeoutMs = 5_000,
  processingConcurrency = 4,
  maxBackoffMs = 60_000,
  finalizeRestrictiveFence = async () => true,
  recoverRestrictiveFences = async () => ({ scanned: 0, recovered: 0 }),
} = {}) => {
  batchSize = Math.max(1, Math.floor(Number(batchSize) || 25));
  processingConcurrency = Math.max(1, Math.floor(Number(processingConcurrency) || 1));
  deliveryTimeoutMs = Math.max(1, Number(deliveryTimeoutMs) || 5_000);
  let timer = null;
  let running = null;
  let lastChurchId = null;

  const collection = () => getFirestore()?.collection("authorizationOutbox") || null;

  const claim = async (eventId) => {
    const db = getFirestore();
    if (!db) return null;
    const ref = db.collection("authorizationOutbox").doc(eventId);
    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) return null;
      const event = snapshot.data();
      const currentTime = now();
      if (event.status === "delivered" || event.status === "blocked") return null;
      if (event.status === "pending" && asTime(event.nextAttemptAt) > currentTime) return null;
      if (event.status === "processing" && asTime(event.leaseUntil) > currentTime) return null;
      if (event.status !== "pending" && event.status !== "processing") return null;
      const leaseToken = randomUUID();
      const attempts = (Number.isSafeInteger(event.attempts) ? event.attempts : 0) + 1;
      transaction.update(ref, {
        status: "processing",
        leaseToken,
        leaseUntil: new Date(currentTime + leaseMs).toISOString(),
        attempts,
        updatedAt: new Date(currentTime).toISOString(),
      });
      return { ...event, attempts, leaseToken };
    });
  };

  const finish = async (event, status, details = {}) => {
    const db = getFirestore();
    if (!db) return false;
    const ref = db.collection("authorizationOutbox").doc(event.eventId);
    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) return false;
      const current = snapshot.data();
      if (current.status !== "processing" || current.leaseToken !== event.leaseToken) return false;
      transaction.update(ref, {
        status,
        leaseToken: null,
        leaseUntil: null,
        updatedAt: new Date(now()).toISOString(),
        ...details,
      });
      return true;
    });
  };

  const processEvent = async (eventId) => {
    const event = await claim(eventId);
    if (!event) return "not-claimed";
    const rtdb = getRealtimeDatabase();
    if (!rtdb) {
      const retryDelay = Math.min(maxBackoffMs, 1_000 * 2 ** Math.min(event.attempts - 1, 6));
      await finish(event, "pending", {
        nextAttemptAt: new Date(now() + retryDelay).toISOString(),
        lastErrorCode: "realtime_database_unavailable",
      });
      return "retry";
    }
    const expectedCollection = event.kind === "membership"
      ? "members"
      : event.kind === "applicationCredential"
        ? "applicationCredentials"
        : "devices";
    const expectedPath = event.kind === "trustedDevice"
      ? `authorization/trustedDevices/${event.subjectId}`
      : `churches/${event.churchId}/authorization/${expectedCollection}/${event.subjectId}`;
    if (event.path !== expectedPath || !event.record ||
        (event.kind !== "trustedDevice" && event.record.churchId !== event.churchId)) {
      await finish(event, "blocked", { blockReason: "invalid_event_binding" });
      logger({ event: "authorization.outbox.blocked", reason: "invalid_event_binding" });
      return "blocked";
    }

    let comparison = null;
    try {
      const reference = rtdb.ref(expectedPath);
      let timeout;
      const transaction = reference.transaction((current) => {
        comparison = compareAuthorizationRecordRevision({
          current,
          incoming: event.record,
          kind: event.kind,
        });
        return comparison.action === "apply" ? event.record : undefined;
      });
      const result = await Promise.race([
        transaction,
        new Promise((_, reject) => {
          timeout = setTimeout(() => {
            const error = new Error("authorization_delivery_timeout");
            error.code = "authorization_delivery_timeout";
            reject(error);
          }, deliveryTimeoutMs);
          timeout.unref?.();
        }),
      ]).finally(() => clearTimeout(timeout));
      if (comparison?.action === "conflict") {
        await finish(event, "blocked", { blockReason: comparison.reason });
        logger({ event: "authorization.outbox.blocked", reason: comparison.reason });
        return "blocked";
      }
      if (!result.committed && !["ignore-stale", "already-applied"].includes(comparison?.action)) {
        throw new Error("authorization_record_transaction_not_committed");
      }
      if (event.restrictiveFenceOperationId) {
        const fenceFinalized = await finalizeRestrictiveFence(event, comparison);
        if (!fenceFinalized) {
          await finish(event, "blocked", { blockReason: "restrictive_fence_reconciliation_failed" });
          logger({ event: "authorization.outbox.blocked", reason: "restrictive_fence_reconciliation_failed" });
          return "blocked";
        }
      }
      const status = comparison?.action === "ignore-stale" ? "superseded" : "delivered";
      const deliveredAt = now();
      const propagationLatencyMs = Math.max(0, deliveredAt - asTime(event.createdAt));
      await finish(event, "delivered", {
        deliveryResult: status,
        deliveredAt: new Date(deliveredAt).toISOString(),
        propagationLatencyMs,
        ...(status === "superseded" ? { supersededByRevision: comparison.currentRevision } : {}),
      });
      logger({
        event: "authorization.outbox.delivered",
        kind: event.kind,
        result: status,
        latencyMs: propagationLatencyMs,
        attempt: event.attempts,
      });
      return status;
    } catch (error) {
      const retryDelay = Math.min(maxBackoffMs, 1_000 * 2 ** Math.min(event.attempts - 1, 6));
      await finish(event, "pending", {
        nextAttemptAt: new Date(now() + retryDelay).toISOString(),
        lastErrorCode: safeErrorCode(error),
      });
      logger({
        event: "authorization.outbox.delivery_failed",
        kind: event.kind,
        errorCode: safeErrorCode(error),
        attempt: event.attempts,
      });
      return "retry";
    }
  };

  const interleaveChurches = (documents) => {
    const byChurch = new Map();
    for (const document of documents) {
      const churchId = String(document.data()?.churchId || "");
      if (!byChurch.has(churchId)) byChurch.set(churchId, []);
      byChurch.get(churchId).push(document);
    }
    const churchIds = [...byChurch.keys()];
    if (churchIds.length < 2) return documents;
    const start = lastChurchId ? churchIds.indexOf(lastChurchId) : -1;
    const orderedChurchIds = churchIds.slice(start + 1).concat(churchIds.slice(0, start + 1));
    const result = [];
    while (result.length < documents.length) {
      let progressed = false;
      for (const churchId of orderedChurchIds) {
        const next = byChurch.get(churchId)?.shift();
        if (!next) continue;
        result.push(next);
        lastChurchId = churchId;
        progressed = true;
      }
      if (!progressed) break;
    }
    return result;
  };

  const queryEligibleEvents = async (outbox, status, currentTime) => {
    const timeField = status === "pending" ? "nextAttemptAt" : "leaseUntil";
    let cursor = null;
    const documents = [];
    for (let page = 0; page < 8; page += 1) {
      let query = outbox
        .where("status", "==", status)
        .where(timeField, "<=", new Date(currentTime).toISOString())
        .orderBy(timeField, "asc")
        .orderBy("createdAt", "asc");
      if (cursor) query = query.startAfter(cursor);
      const snapshot = await query.limit(batchSize).get();
      if (snapshot.empty) break;
      documents.push(...snapshot.docs);
      cursor = snapshot.docs[snapshot.docs.length - 1];
      if (snapshot.size < batchSize) break;
    }
    return documents;
  };

  const runBounded = async (documents, metrics) => {
    const ordered = interleaveChurches(documents);
    for (let offset = 0; offset < ordered.length; offset += processingConcurrency) {
      const batch = ordered.slice(offset, offset + processingConcurrency);
      const results = await Promise.all(batch.map(async (document) => {
        const result = await processEvent(document.id);
        metrics.scanned += 1;
        if (result === "delivered" || result === "superseded") metrics.delivered += 1;
        else if (result === "retry") metrics.retried += 1;
        else if (result === "blocked") metrics.blocked += 1;
        return result;
      }));
      metrics.notClaimed += results.filter((result) => result === "not-claimed").length;
    }
  };

  const runOnce = async () => {
    if (running) return running;
    running = (async () => {
      const outbox = collection();
      const metrics = {
        scanned: 0,
        delivered: 0,
        retried: 0,
        blocked: 0,
        notClaimed: 0,
        pendingDue: 0,
        processingLeaseExpired: 0,
        restrictiveFencesScanned: 0,
        restrictiveFencesRecovered: 0,
      };
      if (!outbox) return metrics;
      try {
        const recovered = await recoverRestrictiveFences({ limit: batchSize });
        metrics.restrictiveFencesScanned = Number(recovered?.scanned) || 0;
        metrics.restrictiveFencesRecovered = Number(recovered?.recovered) || 0;
      } catch (error) {
        logger({ event: "authorization.fence.recovery_failed", errorCode: safeErrorCode(error) });
      }
      const currentTime = now();
      const [pending, expiredProcessing] = await Promise.all([
        queryEligibleEvents(outbox, "pending", currentTime),
        queryEligibleEvents(outbox, "processing", currentTime),
      ]);
      metrics.pendingDue = pending.length;
      metrics.processingLeaseExpired = expiredProcessing.length;
      await runBounded(pending.concat(expiredProcessing), metrics);
      const nowValue = now();
      logger({
        event: "authorization.outbox.poll",
        ...metrics,
        oldestDueAgeMs: [...pending, ...expiredProcessing].reduce((oldest, document) => {
          const createdAt = asTime(document.data()?.createdAt);
          return createdAt ? Math.max(oldest, nowValue - createdAt) : oldest;
        }, 0),
      });
      return metrics;
    })();
    try {
      return await running;
    } finally {
      running = null;
    }
  };

  const start = () => {
    if (timer || !getFirestore()) return false;
    timer = setInterval(() => {
      runOnce().catch((error) => logger({
        event: "authorization.outbox.recovery_failed",
        errorCode: safeErrorCode(error),
      }));
    }, pollIntervalMs);
    timer.unref?.();
    void runOnce().catch((error) => logger({
      event: "authorization.outbox.recovery_failed",
      errorCode: safeErrorCode(error),
    }));
    return true;
  };

  const stop = async () => {
    if (timer) clearInterval(timer);
    timer = null;
    if (running) await running;
  };

  return Object.freeze({ processEvent, runOnce, start, stop });
};
