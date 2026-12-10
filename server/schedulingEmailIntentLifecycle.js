import { FieldPath } from "firebase-admin/firestore";

export async function* readSchedulingEmailPages(query, pageSize = 200) {
  let cursor = null;
  for (;;) {
    const page = await (cursor ? query.startAfter(cursor) : query).limit(pageSize).get();
    if (page.empty) return;
    yield page.docs;
    if (page.size < pageSize) return;
    cursor = page.docs[page.size - 1];
  }
}

export const readSchedulingLeaderMemberships = async ({ db, collection, churchId, teamId }) => {
  const activeMemberships = db.collection(collection).where("churchId", "==", churchId).where("status", "==", "active");
  const leaders = new Map();
  for (const query of [activeMemberships.where("role", "==", "admin"),
    activeMemberships.where(new FieldPath("permissions", "teamScopes", teamId), "==", "edit")]) {
    for await (const page of readSchedulingEmailPages(query)) {
      for (const doc of page) {
        const membership = doc.data();
        if (membership.userId) leaders.set(membership.userId, membership);
      }
    }
  }
  return leaders;
};

const ownsSchedulingActionClaim = (snapshot, claimToken, now) => {
  if (!snapshot?.exists || !claimToken) return false;
  const action = snapshot.data();
  return action.state === "claimed" && action.claimToken === claimToken &&
    Date.parse(action.claimExpiresAt || "") > now().getTime();
};

export const suppressUnclaimedSchedulingEmail = ({ db, ref, reason, timestamp, actionRef = null,
  actionClaimToken = null, now = () => new Date() }) =>
  db.runTransaction(async (transaction) => {
    const [snapshot, actionSnapshot] = await Promise.all([
      transaction.get(ref),
      actionRef ? transaction.get(actionRef) : Promise.resolve(null),
    ]);
    if (actionRef && !ownsSchedulingActionClaim(actionSnapshot, actionClaimToken, now)) return false;
    if (!snapshot.exists || !["ready", "retryable_failure"].includes(snapshot.data().status)) return false;
    transaction.set(ref, { status: "suppressed", suppressionReason: reason, nextAttemptAt: null,
      updatedAt: timestamp() }, { merge: true });
    return true;
  });

/** Convert an abandoned send to an explicit uncertain result without consulting current eligibility. */
export const recoverExpiredSchedulingEmailLease = ({ db, ref, timestamp, actionRef = null,
  actionClaimToken = null, coverageRefs = [], reservationRows = [],
  reservationOwnerOperationId = "", reservationIntentId = "", now = () => new Date() }) =>
  db.runTransaction(async (transaction) => {
    const [snapshot, actionSnapshot, ...deliverySnapshots] = await Promise.all([
      transaction.get(ref),
      actionRef ? transaction.get(actionRef) : Promise.resolve(null),
      ...coverageRefs.map((coverageRef) => transaction.get(coverageRef)),
      ...reservationRows.map((row) => transaction.get(row.ref)),
    ]);
    const coverageSnapshots = deliverySnapshots.slice(0, coverageRefs.length);
    const reservationSnapshots = deliverySnapshots.slice(coverageRefs.length);
    if (actionRef && !ownsSchedulingActionClaim(actionSnapshot, actionClaimToken, now)) return { stale: true };
    if (!snapshot.exists || snapshot.data().status !== "sending") return { recovered: false };
    const row = snapshot.data();
    const leaseExpiresAt = Date.parse(row.sendLeaseExpiresAt || "");
    if (Number.isFinite(leaseExpiresAt) && leaseExpiresAt > now().getTime()) {
      return { recovered: false, active: true, leaseExpiresAt: row.sendLeaseExpiresAt };
    }
    transaction.set(ref, { status: "unknown", failureClassification: "interrupted_after_dispatch_claim",
      reviewReason: "The prior process stopped after the provider call may have begun.", updatedAt: timestamp() },
    { merge: true });
    for (let index = 0; index < coverageRefs.length; index += 1) {
      const coverage = coverageSnapshots[index].exists ? coverageSnapshots[index].data() : null;
      if (coverage?.status === "sending" && coverage.claimToken === row.claimToken) {
        transaction.set(coverageRefs[index], { status: "unknown", failureClassification: "interrupted_after_dispatch_claim",
          reviewReason: "The prior process stopped after the provider call may have begun.", updatedAt: timestamp() },
        { merge: true });
      }
    }
    for (let index = 0; index < reservationRows.length; index += 1) {
      const reservation = reservationSnapshots[index].exists ? reservationSnapshots[index].data() : null;
      if (reservation?.ownerOperationId !== reservationOwnerOperationId ||
          reservation?.intentId !== reservationIntentId || reservation?.state !== "sending") continue;
      transaction.set(reservationRows[index].ref, { state: "unknown", expiresAt: null,
        updatedAt: timestamp() }, { merge: true });
    }
    return { recovered: true };
  });

export const finalizeSchedulingEmail = ({ db, ref, claimToken, patch, timestamp }) =>
  db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    const current = snapshot.exists ? snapshot.data() : null;
    // Recovery cannot distinguish an abandoned claim from a delayed receipt.
    // A receipt from that same attempt is still authoritative.
    const lateAcceptance = patch.status === "sent" && current?.status === "unknown" &&
      current.failureClassification === "interrupted_after_dispatch_claim";
    if (!current || current.claimToken !== claimToken || (current.status !== "sending" && !lateAcceptance)) return false;
    transaction.set(ref, { ...patch, claimToken: null, sendLeaseExpiresAt: null, updatedAt: timestamp() }, { merge: true });
    return true;
  });
