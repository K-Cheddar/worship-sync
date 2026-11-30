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

export const suppressUnclaimedSchedulingEmail = ({ db, ref, reason, timestamp }) =>
  db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists || !["ready", "retryable_failure"].includes(snapshot.data().status)) return false;
    transaction.set(ref, { status: "suppressed", suppressionReason: reason, nextAttemptAt: null,
      updatedAt: timestamp() }, { merge: true });
    return true;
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
