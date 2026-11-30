import crypto from "node:crypto";

const MANUAL_SEND_LEASE_MS = 15 * 60_000;

export const claimManualPublishedScheduleEmail = async ({
  db,
  collections,
  actionId,
  actorUid,
  httpError,
  now = () => new Date(),
}) => {
  if (!db?.runTransaction) return null;
  const actionRef = db.collection(collections.teamSchedulingActions).doc(actionId);
  const intentQuery = db.collection(collections.notificationIntents)
    .where("operationId", "==", actionId).limit(500);
  const claimToken = crypto.randomUUID();
  const claimedAt = now().toISOString();
  const claimExpiresAt = new Date(Date.parse(claimedAt) + MANUAL_SEND_LEASE_MS).toISOString();
  const result = await db.runTransaction(async (transaction) => {
    const [actionSnapshot, intentSnapshot] = await Promise.all([
      transaction.get(actionRef),
      transaction.get(intentQuery),
    ]);
    if (!actionSnapshot.exists) return null;
    const action = actionSnapshot.data();
    if (action.manualDeliveryInProgress &&
        Date.parse(action.manualDeliveryInProgress.claimExpiresAt || "") > Date.parse(claimedAt)) {
      throw httpError(409, "A manual schedule email is running. Try manual sending again after it finishes.");
    }
    if (action.state === "claimed" && Date.parse(action.claimExpiresAt || "") > Date.parse(claimedAt)) {
      throw httpError(409, "Automatic schedule email is running. Try manual sending again after it finishes.");
    }
    if (action.manualDeliveryInProgress) {
      transaction.set(actionRef, {
        state: "review_required",
        enabled: false,
        claimToken: null,
        claimOwner: null,
        claimedAt: null,
        claimExpiresAt: null,
        manualDeliveryInProgress: null,
        manualDeliveryReviewRequiredAt: claimedAt,
        lastError: "A prior manual schedule email may have stopped while sending. Review delivery history before sending again.",
        updatedAt: claimedAt,
      }, { merge: true });
      return { reviewRequired: true };
    }
    if (!action.enabled || !["pending", "retryable_failure", "claimed"].includes(action.state)) return null;
    const interruptedSend = intentSnapshot.docs.some((doc) => doc.data().status === "sending");
    if (interruptedSend) {
      throw httpError(409, "A schedule email may still be sending. Review its status before manual sending.");
    }
    transaction.set(actionRef, {
      state: "claimed",
      claimToken,
      claimOwner: `manual_schedule_send:${actorUid}`,
      claimedAt,
      claimExpiresAt,
      manualDeliveryInProgress: { claimToken, startedAt: claimedAt, claimExpiresAt },
      updatedAt: claimedAt,
    }, { merge: true });
    return { actionRef, claimToken };
  });
  if (result?.reviewRequired) {
    throw httpError(409, "A prior manual schedule email may have stopped while sending. Review delivery history before sending again.");
  }
  return result;
};

export const releaseManualPublishedScheduleEmail = async ({
  db,
  claim,
  reviewRequired = false,
  now = () => new Date(),
}) => {
  if (!claim || !db?.runTransaction) return;
  const updatedAt = now().toISOString();
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(claim.actionRef);
    if (!snapshot.exists || snapshot.data().manualDeliveryInProgress?.claimToken !== claim.claimToken) return;
    const action = snapshot.data();
    const stillOwned = action.claimToken === claim.claimToken;
    transaction.set(claim.actionRef, {
      ...(stillOwned ? {
        state: reviewRequired ? "review_required" : "pending",
        enabled: !reviewRequired,
        claimToken: null,
        claimOwner: null,
        claimedAt: null,
        claimExpiresAt: null,
        ...(reviewRequired ? {
          manualDeliveryReviewRequiredAt: updatedAt,
          lastError: "A manual schedule email did not finish cleanly. Review delivery history before automatic sending.",
        } : { nextAttemptAt: updatedAt, lastError: null }),
      } : {}),
      manualDeliveryInProgress: null,
      result: { ...(action.result || {}), lifecycle: reviewRequired
        ? "manual_schedule_delivery_review_required" : "manual_schedule_delivery_reconciliation" },
      updatedAt,
    }, { merge: true });
  });
};
