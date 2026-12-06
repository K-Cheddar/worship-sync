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
  maxBackoffMs = 60_000,
} = {}) => {
  let timer = null;
  let running = null;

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
    const expectedCollection = event.kind === "membership" ? "members" : "devices";
    const expectedPath = `churches/${event.churchId}/authorization/${expectedCollection}/${event.subjectId}`;
    if (event.path !== expectedPath || !event.record || event.record.churchId !== event.churchId) {
      await finish(event, "blocked", { blockReason: "invalid_event_binding" });
      logger({ event: "authorization.outbox.blocked", reason: "invalid_event_binding" });
      return "blocked";
    }

    let comparison = null;
    try {
      const reference = rtdb.ref(expectedPath);
      const result = await reference.transaction((current) => {
        comparison = compareAuthorizationRecordRevision({
          current,
          incoming: event.record,
          kind: event.kind,
        });
        return comparison.action === "apply" ? event.record : undefined;
      });
      if (comparison?.action === "conflict") {
        await finish(event, "blocked", { blockReason: comparison.reason });
        logger({ event: "authorization.outbox.blocked", reason: comparison.reason });
        return "blocked";
      }
      if (!result.committed && !["ignore-stale", "already-applied"].includes(comparison?.action)) {
        throw new Error("authorization_record_transaction_not_committed");
      }
      const status = comparison?.action === "ignore-stale" ? "superseded" : "delivered";
      await finish(event, "delivered", {
        deliveryResult: status,
        deliveredAt: new Date(now()).toISOString(),
        ...(status === "superseded" ? { supersededByRevision: comparison.currentRevision } : {}),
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

  const runOnce = async () => {
    if (running) return running;
    running = (async () => {
      const outbox = collection();
      if (!outbox) return { scanned: 0, delivered: 0 };
      let scanned = 0;
      let delivered = 0;
      for (const status of ["pending", "processing"]) {
        let cursor = null;
        for (let page = 0; page < 8; page += 1) {
          let query = outbox.where("status", "==", status);
          if (cursor) query = query.startAfter(cursor);
          const snapshot = await query.limit(batchSize).get();
          if (snapshot.empty) break;
          for (const document of snapshot.docs) {
            scanned += 1;
            const result = await processEvent(document.id);
            if (result === "delivered" || result === "superseded") delivered += 1;
          }
          cursor = snapshot.docs[snapshot.docs.length - 1];
          if (snapshot.size < batchSize) break;
        }
      }
      return { scanned, delivered };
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
