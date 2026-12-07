import { createHash, randomUUID } from "node:crypto";
import { compareAuthorizationRecordRevision } from "./authorizationRevisions.js";

const OPERATION_COLLECTION = "authorizationFenceOperations";
const ACTIVE_STATUSES = new Set(["preparing", "fenced", "committed", "recovering", "manual-review"]);
const safeCode = (error) => String(error?.code || error?.name || "authorization_fence_failed")
  .replace(/[^a-zA-Z0-9_-]/g, "_")
  .slice(0, 64);

const scopeKeyFor = (scope) => createHash("sha256")
  .update(JSON.stringify([
    scope.kind,
    // Trusted-device authority and its RTDB fence are global across churches.
    // Use one durable lock key so a revoke started from one church also blocks
    // token issuance and concurrent revocation work in every other church.
    scope.kind === "trustedDevice" ? null : scope.churchId,
    scope.subjectId,
    scope.documentId || null,
    scope.collectionName || null,
  ]))
  .digest("hex");

const authorizationPathFor = ({ kind, churchId, subjectId }) => kind === "trustedDevice"
  ? `authorization/trustedDevices/${subjectId}`
  : `churches/${churchId}/authorization/${kind === "membership"
    ? "members"
    : kind === "applicationCredential" ? "applicationCredentials" : "devices"}/${subjectId}`;

const fencePathFor = ({ kind, subjectId }) =>
  `authorization/restrictiveFences/${kind}/${subjectId}`;

const unavailable = () => {
  const error = new Error("Current live authorization is still being synchronized.");
  error.statusCode = 503;
  error.code = "AUTHORIZATION_UNAVAILABLE";
  return error;
};

/**
 * Coordinates a server-owned RTDB denial fence with Firestore authority changes.
 * The Firestore operation document is the durable lock and recovery cursor. A
 * committed change keeps the fence until its outbox event has reconciled the
 * latest Firestore record into RTDB.
 */
export const createRestrictiveAuthorizationFenceCoordinator = ({
  getFirestore,
  getRealtimeDatabase,
  loadAuthorizationEvent,
  now = () => Date.now(),
  leaseMs = 30_000,
  logger = () => {},
} = {}) => {
  const operationRefFor = (db, scopeKey) =>
    db.collection(OPERATION_COLLECTION).doc(scopeKey);

  const begin = async (inputScope) => {
    const scope = Object.freeze({
      kind: String(inputScope?.kind || ""),
      churchId: String(inputScope?.churchId || ""),
      subjectId: String(inputScope?.subjectId || ""),
      ...(inputScope?.documentId ? { documentId: String(inputScope.documentId) } : {}),
      ...(inputScope?.collectionName ? { collectionName: String(inputScope.collectionName) } : {}),
    });
    if (!new Set(["membership", "applicationCredential", "trustedDevice", "device"]).has(scope.kind) ||
        !scope.churchId || !scope.subjectId ||
        (scope.kind === "applicationCredential" && !scope.documentId)) {
      throw new TypeError("Restrictive authorization fence scope is incomplete.");
    }
    const db = getFirestore();
    const rtdb = getRealtimeDatabase();
    if (!db || !rtdb) return null;
    const scopeKey = scopeKeyFor(scope);
    const operationId = randomUUID();
    const ownerToken = randomUUID();
    const operationRef = operationRefFor(db, scopeKey);
    const leaseUntil = new Date(now() + leaseMs).toISOString();

    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(operationRef);
      if (snapshot.exists && ACTIVE_STATUSES.has(snapshot.data()?.status)) throw unavailable();
      transaction.set(operationRef, {
        scopeKey,
        scope,
        kind: scope.kind,
        churchId: scope.churchId,
        subjectId: scope.subjectId,
        operationId,
        ownerToken,
        status: "preparing",
        eventId: null,
        createdAt: new Date(now()).toISOString(),
        updatedAt: new Date(now()).toISOString(),
        leaseUntil,
      });
    });

    try {
      const fenceRef = rtdb.ref(fencePathFor(scope));
      const result = await fenceRef.transaction((current) => {
        if (current?.active === true && current.operationId !== operationId) return undefined;
        return {
          active: true,
          operationId,
          scopeKey,
          kind: scope.kind,
          churchId: scope.churchId,
          subjectId: scope.subjectId,
          createdAt: new Date(now()).toISOString(),
        };
      });
      if (!result?.committed || result.snapshot?.val?.()?.operationId !== operationId) throw unavailable();
      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(operationRef);
        const current = snapshot.data();
        if (!snapshot.exists || current?.operationId !== operationId || current?.ownerToken !== ownerToken || current?.status !== "preparing") {
          throw unavailable();
        }
        transaction.update(operationRef, {
          status: "fenced",
          updatedAt: new Date(now()).toISOString(),
          leaseUntil: new Date(now() + leaseMs).toISOString(),
        });
      });
      return Object.freeze({ scope, scopeKey, operationId, ownerToken });
    } catch (error) {
      logger({ event: "authorization.fence.establish_failed", kind: scope.kind, scopeKey, errorCode: safeCode(error) });
      await recoverOperation({ scope, scopeKey, operationId }, { force: true }).catch(() => false);
      throw unavailable();
    }
  };

  const assertClear = async (scopes = []) => {
    const db = getFirestore();
    if (!db) return true;
    for (const scope of scopes.filter(Boolean)) {
      const snapshot = await operationRefFor(db, scopeKeyFor(scope)).get();
      if (snapshot.exists && ACTIVE_STATUSES.has(snapshot.data()?.status)) throw unavailable();
    }
    return true;
  };

  const getForTransaction = async (transaction, db, operation) => {
    if (!operation) return null;
    const ref = operationRefFor(db, operation.scopeKey);
    const snapshot = await transaction.get(ref);
    const current = snapshot.data();
    if (!snapshot.exists || current?.operationId !== operation.operationId ||
        current?.ownerToken !== operation.ownerToken || current?.status !== "fenced") throw unavailable();
    return ref;
  };

  const commitInTransaction = (transaction, operation, operationRef, event) => {
    if (!operation) return event;
    const fencedEvent = {
      ...event,
      restrictiveFenceOperationId: operation.operationId,
      restrictiveFenceScopeKey: operation.scopeKey,
      restrictiveFenceScope: operation.scope,
    };
    transaction.update(operationRef, {
      status: "committed",
      eventId: event.eventId,
      event,
      ownerToken: null,
      leaseUntil: null,
      updatedAt: new Date(now()).toISOString(),
    });
    return fencedEvent;
  };

  const setStatus = async (operation, status, details = {}) => {
    const db = getFirestore();
    if (!db) return false;
    const ref = operationRefFor(db, operation.scopeKey);
    return db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists || snapshot.data()?.operationId !== operation.operationId) return false;
      transaction.update(ref, { status, updatedAt: new Date(now()).toISOString(), ...details });
      return true;
    });
  };

  const reconcileAndClear = async (operation, { recoveryToken = null, resolvedStatus }) => {
    const db = getFirestore();
    const rtdb = getRealtimeDatabase();
    if (!db || !rtdb) throw unavailable();
    const operationRef = operationRefFor(db, operation.scopeKey);
    const operationSnapshot = await operationRef.get();
    const currentOperation = operationSnapshot.data();
    if (!operationSnapshot.exists || currentOperation?.operationId !== operation.operationId) return false;
    if (recoveryToken) {
      if (currentOperation.status !== "recovering" || currentOperation.recoveryToken !== recoveryToken) return false;
    } else if (currentOperation.status !== "committed" || currentOperation.eventId !== operation.eventId) {
      return false;
    }

    const authorityEvent = await loadAuthorizationEvent(operation.scope);
    if (!authorityEvent?.record || authorityEvent.path !== authorizationPathFor(operation.scope)) {
      await setStatus(operation, "manual-review", { recoveryReason: "authoritative_record_missing", ownerToken: null, leaseUntil: null });
      return false;
    }
    let comparison = null;
    const recordRef = rtdb.ref(authorityEvent.path);
    const recordTransaction = await recordRef.transaction((current) => {
      comparison = compareAuthorizationRecordRevision({ current, incoming: authorityEvent.record, kind: authorityEvent.kind });
      return comparison.action === "apply" ? authorityEvent.record : undefined;
    });
    if (comparison?.action === "conflict" || comparison?.action === "ignore-stale" ||
        (comparison?.action === "apply" && !recordTransaction?.committed)) {
      await setStatus(operation, "manual-review", {
        recoveryReason: comparison?.reason || comparison?.action || "authority_reconciliation_failed",
        ownerToken: null,
        leaseUntil: null,
      });
      return false;
    }

    const fenceRef = rtdb.ref(fencePathFor(operation.scope));
    let fenceCleared = false;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const result = await fenceRef.transaction((current) => {
        if (current == null || current.operationId !== operation.operationId) return undefined;
        return null;
      });
      if (result?.committed && result.snapshot?.val?.() == null) {
        fenceCleared = true;
        break;
      }
      // Inspect the transaction result before deciding whether this operation
      // can release its own fence; never retry against a newer operation ID.
      const currentFence = result?.snapshot?.val?.() ?? null;
      if (currentFence == null) {
        fenceCleared = true;
        break;
      }
      if (currentFence.operationId !== operation.operationId) return false;
    }
    if (!fenceCleared) return false;

    const updated = await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(operationRef);
      const current = snapshot.data();
      if (!snapshot.exists || current?.operationId !== operation.operationId) return false;
      if (recoveryToken && (current.status !== "recovering" || current.recoveryToken !== recoveryToken)) return false;
      if (!recoveryToken && (current.status !== "committed" || current.eventId !== operation.eventId)) return false;
      transaction.update(operationRef, {
        status: resolvedStatus,
        ownerToken: null,
        recoveryToken: null,
        leaseUntil: null,
        resolvedAt: new Date(now()).toISOString(),
        updatedAt: new Date(now()).toISOString(),
        recoveryReason: null,
      });
      return true;
    });
    return Boolean(updated);
  };

  const finalizeEvent = async (event) => {
    if (!event?.restrictiveFenceOperationId || !event?.restrictiveFenceScopeKey) return true;
    const db = getFirestore();
    if (!db) return false;
    const operationRef = operationRefFor(db, event.restrictiveFenceScopeKey);
    const current = await operationRef.get();
    if (!current.exists || current.data()?.operationId !== event.restrictiveFenceOperationId) return false;
    if (current.data()?.status === "delivered") return true;
    const operation = {
      scope: event.restrictiveFenceScope || {
        kind: event.kind,
        churchId: event.churchId,
        subjectId: event.subjectId,
      },
      scopeKey: event.restrictiveFenceScopeKey,
      operationId: event.restrictiveFenceOperationId,
      eventId: event.eventId,
    };
    return reconcileAndClear(operation, { resolvedStatus: "delivered" });
  };

  const recoverOperation = async (operation, { force = false } = {}) => {
    const db = getFirestore();
    if (!db) return false;
    const ref = operationRefFor(db, operation.scopeKey);
    const recoveryToken = randomUUID();
    const claimed = await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) return null;
      const current = snapshot.data();
      const recoverableStatus = ["preparing", "fenced", "recovering"].includes(current.status) ||
        (force && current.status === "aborted");
      if (current.operationId !== operation.operationId || !recoverableStatus) return null;
      if (!force && new Date(current.leaseUntil || "").getTime() > now()) return null;
      transaction.update(ref, {
        status: "recovering",
        recoveryToken,
        ownerToken: null,
        leaseUntil: new Date(now() + leaseMs).toISOString(),
        updatedAt: new Date(now()).toISOString(),
      });
      return { ...current, status: "recovering", recoveryToken };
    });
    if (!claimed) return false;
    try {
      const result = await reconcileAndClear({ ...operation, scope: claimed.scope }, {
        recoveryToken,
        resolvedStatus: "aborted",
      });
      if (result) logger({ event: "authorization.fence.recovered", kind: claimed.scope.kind, scopeKey: operation.scopeKey });
      return result;
    } catch (error) {
      await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists || snapshot.data()?.operationId !== operation.operationId ||
            snapshot.data()?.recoveryToken !== recoveryToken) return;
        transaction.update(ref, {
          status: "recovering",
          leaseUntil: new Date(now() + leaseMs).toISOString(),
          lastErrorCode: safeCode(error),
          updatedAt: new Date(now()).toISOString(),
        });
      }).catch(() => {});
      logger({ event: "authorization.fence.recovery_failed", scopeKey: operation.scopeKey, errorCode: safeCode(error) });
      return false;
    }
  };

  const recoverDue = async ({ limit = 50 } = {}) => {
    const db = getFirestore();
    if (!db) return { scanned: 0, recovered: 0 };
    const dueAt = new Date(now()).toISOString();
    const snapshots = await Promise.all(["preparing", "fenced", "recovering"].map((status) =>
      db.collection(OPERATION_COLLECTION)
        .where("status", "==", status)
        .where("leaseUntil", "<=", dueAt)
        .orderBy("leaseUntil", "asc")
        .limit(limit)
        .get()));
    const operations = snapshots.flatMap((snapshot) => snapshot.docs.map((document) => ({
      scopeKey: document.id,
      operationId: document.data().operationId,
      scope: document.data().scope,
    })));
    let recovered = 0;
    for (const operation of operations) if (await recoverOperation(operation)) recovered += 1;
    return { scanned: operations.length, recovered };
  };

  return Object.freeze({
    begin,
    assertClear,
    getForTransaction,
    commitInTransaction,
    finalizeEvent,
    recoverOperation,
    recoverDue,
    scopeKeyFor,
    authorizationPathFor,
    fencePathFor,
  });
};
