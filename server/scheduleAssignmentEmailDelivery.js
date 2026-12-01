import { deliveryKey } from "./notificationLedger.js";

export const scheduleAssignmentEmailIdentity = ({ churchId, scheduleId, memberId, email = "", slots,
  purpose = "schedule_assignment_email_notification", hashValue }) => {
  const slotKeys = [...new Set((slots || []).map((slot) => `${slot.occurrenceId}#${slot.cellKey}`))].sort();
  const coverageHash = hashValue(JSON.stringify(slotKeys));
  const recipientHash = hashValue(String(email || "").trim().toLowerCase());
  const logical = [churchId, scheduleId, memberId, purpose, "email", recipientHash, coverageHash].join("|");
  const idempotencyKey = hashValue(logical);
  return {
    intentId: hashValue(`${churchId}|notification-intent|${idempotencyKey}`),
    idempotencyKey,
    providerIdempotencyKey: hashValue(`resend|${logical}`),
    coverageHash,
  };
};

export const scheduleAssignmentCoverageRows = ({ churchId, scheduleId, recipientEmail, memberId, slots, hashValue,
  collections, db, event = "schedule.assigned", coverageRecipient = recipientEmail }) => (slots || []).map((slot) => {
  const coverageOccurrenceId = String(slot.coverageOccurrenceId || slot.occurrenceId || "");
  const key = deliveryKey({ recipient: coverageRecipient, event, subject: scheduleId,
    occurrence: `${coverageOccurrenceId}#${slot.cellKey}` });
  const id = hashValue(`${churchId}|${key}`);
  return {
    ref: db.collection(collections.notificationDeliveries).doc(id), id, deliveryKey: key,
    recipientId: memberId, occurrenceId: slot.occurrenceId, cellKey: slot.cellKey,
    coverageOccurrenceId, event, deliveryRecipient: coverageRecipient,
  };
});

const ownsAction = (snapshot, token, now) => {
  if (!snapshot?.exists || !token) return false;
  const action = snapshot.data();
  return action.state === "claimed" && action.claimToken === token &&
    Date.parse(action.claimExpiresAt || "") > now().getTime();
};

export const isScheduleAssignmentCoverageAccepted = (row, recipientId) => {
  if (!row) return false;
  if (Array.isArray(row.acceptedMembers)) return row.acceptedMembers.includes(recipientId);
  if (["sending", "unknown", "review_required", "failed", "retryable_failure", "suppressed"].includes(row.status)) return false;
  if (row.recipientId || row.memberId) return (row.recipientId || row.memberId) === recipientId;
  // Historical ledger rows predate holder identity. Preserve them as evidence.
  return row.status !== "sending" && row.status !== "unknown" && row.status !== "review_required" &&
    row.status !== "failed" && row.status !== "retryable_failure";
};

/** A new, authorized manual Send may revive work automation suppressed before dispatch. */
export const rearmSuppressedScheduleAssignmentEmailForManual = async ({ db, ref, actionRef = null,
  actionClaimToken = null, deliveryAuthorization, timestamp, now = () => new Date() }) =>
  db.runTransaction(async (transaction) => {
    const [intentSnapshot, actionSnapshot] = await Promise.all([
      transaction.get(ref), actionRef ? transaction.get(actionRef) : Promise.resolve(null),
    ]);
    if (actionRef && !ownsAction(actionSnapshot, actionClaimToken, now)) return false;
    if (!intentSnapshot.exists || intentSnapshot.data().status !== "suppressed" ||
        ["assignment_coverage_already_accepted", "already_sent_manually"].includes(intentSnapshot.data().suppressionReason)) return false;
    const intent = intentSnapshot.data();
    if (intent.providerDispatchClaimedAt) {
      const safeRetry = intent.failureClassification === "provider_rejected_retryable" &&
        Number.isFinite(Date.parse(intent.safeToRetryUntil || "")) && Date.parse(intent.safeToRetryUntil) > now().getTime();
      if (!safeRetry) {
        transaction.set(ref, { status: "review_required", failureClassification: "manual_recovery_requires_review",
          reviewReason: "The provider was previously called for this intent. Review delivery history before sending again.",
          updatedAt: timestamp() }, { merge: true });
        return false;
      }
      transaction.set(ref, { status: "retryable_failure", suppressionReason: null, deliveryAuthorization,
        updatedAt: timestamp() }, { merge: true });
      return true;
    }
    transaction.set(ref, { status: "ready", suppressionReason: null, failureClassification: null,
      reviewReason: null, claimToken: null, sendLeaseExpiresAt: null, nextAttemptAt: null,
      attemptCount: 0, firstAttemptAt: null, safeToRetryUntil: null, messageFingerprint: "",
      createdAt: timestamp(), deliveryAuthorization, updatedAt: timestamp() }, { merge: true });
    return true;
  });

/** Atomically claim the message intent and every assignment slot it covers. */
export const claimScheduleAssignmentEmail = async ({ db, ref, actionRef = null, actionClaimToken = null,
  coverageRows, recipientId, claimToken, timestamp, now = () => new Date(), leaseMs = 5 * 60_000,
  allowKnownFailedRetry = false }) => db.runTransaction(async (transaction) => {
  const [intentSnapshot, actionSnapshot, ...coverageSnapshots] = await Promise.all([
    transaction.get(ref),
    actionRef ? transaction.get(actionRef) : Promise.resolve(null),
    ...coverageRows.map((row) => transaction.get(row.ref)),
  ]);
  if (actionRef && !ownsAction(actionSnapshot, actionClaimToken, now)) return { terminal: "stale" };
  if (!intentSnapshot.exists) return { terminal: "stale" };
  const intent = intentSnapshot.data();
  if (intent.status === "sent") return { terminal: "sent" };
  if (["unknown", "review_required", "suppressed"].includes(intent.status)) return { terminal: "review" };
  if (intent.status === "sending") {
    const expiresAt = Date.parse(intent.sendLeaseExpiresAt || "");
    if (Number.isFinite(expiresAt) && expiresAt > now().getTime()) return { terminal: "in_progress", leaseExpiresAt: intent.sendLeaseExpiresAt };
    transaction.set(ref, { status: "unknown", failureClassification: "interrupted_after_dispatch_claim",
      reviewReason: "The prior process stopped after the provider call may have begun.", updatedAt: timestamp() }, { merge: true });
    for (let index = 0; index < coverageRows.length; index += 1) {
      const row = coverageSnapshots[index].exists ? coverageSnapshots[index].data() : null;
      if (row?.status === "sending" && row.claimToken === intent.claimToken) {
        transaction.set(coverageRows[index].ref, { status: "unknown", failureClassification: "interrupted_after_dispatch_claim",
          updatedAt: timestamp() }, { merge: true });
      }
    }
    return { terminal: "review" };
  }
  if (!["ready", "retryable_failure", "failed"].includes(intent.status)) return { terminal: "review" };
  if (intent.status === "failed" && !allowKnownFailedRetry) return { terminal: "review" };
  if (intent.status === "retryable_failure" && Date.parse(intent.nextAttemptAt || "") > now().getTime()) {
    return { terminal: "retry_later", nextAttemptAt: intent.nextAttemptAt };
  }
  if (intent.status === "retryable_failure" && Number.isFinite(Date.parse(intent.safeToRetryUntil || "")) &&
      Date.parse(intent.safeToRetryUntil) <= now().getTime()) {
    transaction.set(ref, { status: "review_required", failureClassification: "retry_window_expired",
      reviewReason: "The safe email retry window expired before delivery.", updatedAt: timestamp() }, { merge: true });
    return { terminal: "review" };
  }
  const sendRows = [];
  for (let index = 0; index < coverageRows.length; index += 1) {
    const row = coverageSnapshots[index].exists ? coverageSnapshots[index].data() : null;
    if (isScheduleAssignmentCoverageAccepted(row, recipientId)) continue;
    if (row?.status === "sending") {
      const expiresAt = Date.parse(row.sendLeaseExpiresAt || "");
      if (Number.isFinite(expiresAt) && expiresAt > now().getTime()) {
        return { terminal: "in_progress", leaseExpiresAt: row.sendLeaseExpiresAt };
      }
      transaction.set(coverageRows[index].ref, { status: "unknown", failureClassification: "interrupted_after_dispatch_claim",
        reviewReason: "The prior process stopped after the provider call may have begun.", updatedAt: timestamp() }, { merge: true });
      transaction.set(ref, { status: "unknown", failureClassification: "interrupted_after_dispatch_claim",
        reviewReason: "The prior process stopped after the provider call may have begun.", updatedAt: timestamp() }, { merge: true });
      return { terminal: "review" };
    }
    if (["unknown", "review_required"].includes(row?.status)) {
      transaction.set(ref, { status: "review_required", failureClassification: "assignment_coverage_uncertain",
        reviewReason: "An overlapping assignment delivery has an uncertain outcome. Review delivery history before sending again.",
        updatedAt: timestamp() }, { merge: true });
      return { terminal: "review" };
    }
    if (row?.status === "retryable_failure" && Date.parse(row.nextAttemptAt || "") > now().getTime()) {
      return { terminal: "retry_later", nextAttemptAt: row.nextAttemptAt };
    }
    sendRows.push({ row: coverageRows[index], snapshot: row });
  }
  if (!sendRows.length) {
    transaction.set(ref, { status: "suppressed", suppressionReason: "assignment_coverage_already_accepted",
      claimToken: null, sendLeaseExpiresAt: null, nextAttemptAt: null, updatedAt: timestamp() }, { merge: true });
    return { terminal: "sent" };
  }
  const leaseExpiresAt = new Date(now().getTime() + leaseMs).toISOString();
  const attemptCount = Math.max(0, Number(intent.attemptCount || 0)) + 1;
  if (attemptCount > 3) {
    transaction.set(ref, { status: "review_required", failureClassification: "attempt_limit_reached",
      reviewReason: "The email retry limit was reached.", updatedAt: timestamp() }, { merge: true });
    return { terminal: "review" };
  }
  for (const { row, snapshot } of sendRows) {
    const previouslyAcceptedMember = snapshot?.recipientId || snapshot?.memberId;
    const acceptedMembers = Array.isArray(snapshot?.acceptedMembers)
      ? snapshot.acceptedMembers
      : (previouslyAcceptedMember && isScheduleAssignmentCoverageAccepted(snapshot, previouslyAcceptedMember)
        ? [previouslyAcceptedMember] : null);
    transaction.set(row.ref, { churchId: intent.churchId, deliveryKey: row.deliveryKey,
      recipient: row.deliveryRecipient || intent.recipientEmail, recipientId,
      event: row.event || intent.coverageEvent || "schedule.assigned", subject: intent.scheduleId,
      occurrence: `${row.coverageOccurrenceId || row.occurrenceId}#${row.cellKey}`, status: "sending", claimToken,
      intentId: ref.id, sendLeaseExpiresAt: leaseExpiresAt, updatedAt: timestamp(),
      ...(acceptedMembers ? { acceptedMembers } : {}),
      ...(snapshot ? {} : { createdAt: timestamp() }) }, { merge: true });
  }
  transaction.set(ref, { status: "sending", claimToken, sendLeaseExpiresAt: leaseExpiresAt,
    attemptCount, firstAttemptAt: intent.firstAttemptAt || timestamp(),
    assignmentCoverage: sendRows.map(({ row }) => ({ id: row.id, occurrenceId: row.occurrenceId,
      coverageOccurrenceId: row.coverageOccurrenceId || row.occurrenceId, cellKey: row.cellKey })),
    updatedAt: timestamp() }, { merge: true });
  return { terminal: "claimed", leaseExpiresAt, toSendRows: sendRows.map(({ row }) => row) };
});

/** Record provider evidence and all covered assignment identities in one transaction. */
export const acceptScheduleAssignmentEmail = async ({ db, ref, coverageRows, recipientId, claimToken,
  providerMessageId, timestamp, buildConfirmationFollowUpWork = null }) => db.runTransaction(async (transaction) => {
  const [intentSnapshot, ...coverageSnapshots] = await Promise.all([
    transaction.get(ref), ...coverageRows.map((row) => transaction.get(row.ref)),
  ]);
  if (!intentSnapshot.exists) return false;
  const intent = intentSnapshot.data();
  const lateAcceptance = intent.status === "unknown" &&
    intent.failureClassification === "interrupted_after_dispatch_claim";
  if (intent.claimToken !== claimToken || (intent.status !== "sending" && !lateAcceptance)) return false;
  const acceptedAt = timestamp();
  const followUpWork = typeof buildConfirmationFollowUpWork === "function"
    ? await buildConfirmationFollowUpWork({ transaction, db, intent, coverageRows, recipientId, acceptedAt, providerMessageId })
    : null;
  const existingFollowUp = followUpWork?.ref ? await transaction.get(followUpWork.ref) : null;
  transaction.set(ref, { status: "sent", providerMessageId, providerAcceptedAt: acceptedAt, sentAt: acceptedAt,
    failureClassification: null, reviewReason: null, claimToken: null, sendLeaseExpiresAt: null, updatedAt: acceptedAt },
  { merge: true });
  for (let index = 0; index < coverageRows.length; index += 1) {
    const current = coverageSnapshots[index].exists ? coverageSnapshots[index].data() : {};
    const acceptedMembers = [...new Set([...(current.acceptedMembers || []),
      ...((current.recipientId || current.memberId) ? [current.recipientId || current.memberId] : []), recipientId])];
    transaction.set(coverageRows[index].ref, { status: "sent", acceptedMembers, recipientId,
      event: coverageRows[index].event || "schedule.assigned",
      providerMessageId, providerAcceptedAt: acceptedAt, claimToken: null, sendLeaseExpiresAt: null,
      updatedAt: acceptedAt }, { merge: true });
  }
  if (followUpWork?.ref && followUpWork.data && !existingFollowUp?.exists) {
    transaction.create(followUpWork.ref, followUpWork.data);
  }
  return true;
});

export const confirmScheduleAssignmentEmailDispatch = async ({ db, ref, coverageRows, actionRef = null, actionClaimToken = null,
  claimToken, allowManualFence = false, validateDispatch = null, now = () => new Date() }) => db.runTransaction(async (transaction) => {
  const [intentSnapshot, actionSnapshot, ...coverageSnapshots] = await Promise.all([
    transaction.get(ref), actionRef ? transaction.get(actionRef) : Promise.resolve(null),
    ...coverageRows.map((row) => transaction.get(row.ref)),
  ]);
  if (actionRef && (!ownsAction(actionSnapshot, actionClaimToken, now) || actionSnapshot.data().cancelRequestedAt ||
      (allowManualFence
        ? actionSnapshot.data().manualDeliveryInProgress?.claimToken !== actionClaimToken
        : actionSnapshot.data().manualDeliveryInProgress))) return false;
  if (!intentSnapshot.exists) return false;
  const intent = intentSnapshot.data();
  if (intent.status !== "sending" || intent.claimToken !== claimToken) return false;
  const dispatchClaimedAt = now();
  const dispatchClaimedAtMs = dispatchClaimedAt.getTime();
  const intentLeaseExpiresAt = Date.parse(intent.sendLeaseExpiresAt || "");
  if (!Number.isFinite(intentLeaseExpiresAt) || intentLeaseExpiresAt <= dispatchClaimedAtMs ||
      intent.providerDispatchClaimToken === claimToken) return false;
  if (!coverageSnapshots.every((snapshot) => {
    if (!snapshot.exists) return false;
    const coverage = snapshot.data();
    const leaseExpiresAt = Date.parse(coverage.sendLeaseExpiresAt || "");
    return coverage.status === "sending" && coverage.claimToken === claimToken &&
      Number.isFinite(leaseExpiresAt) && leaseExpiresAt > dispatchClaimedAtMs &&
      coverage.providerDispatchClaimToken !== claimToken;
  })) return false;
  if (typeof validateDispatch === "function" && !await validateDispatch({ transaction, intent })) return false;
  const timestamp = dispatchClaimedAt.toISOString();
  transaction.set(ref, { providerDispatchClaimToken: claimToken,
    providerDispatchClaimedAt: timestamp, updatedAt: timestamp }, { merge: true });
  for (const row of coverageRows) {
    transaction.set(row.ref, { providerDispatchClaimToken: claimToken,
      providerDispatchClaimedAt: timestamp, updatedAt: timestamp }, { merge: true });
  }
  return true;
});

/** Persist a definitive rejection, retryable rejection, or uncertain provider outcome. */
export const finishScheduleAssignmentEmail = async ({ db, ref, coverageRows, claimToken, actionRef = null,
  actionClaimToken = null, now = () => new Date(), status,
  failureClassification, reviewReason = null, nextAttemptAt = null, safeToRetryUntil = null,
  providerMessageId = null, lastError = null, clearProviderDispatchClaim = false, timestamp }) =>
  db.runTransaction(async (transaction) => {
    const [intentSnapshot, actionSnapshot, ...coverageSnapshots] = await Promise.all([
      transaction.get(ref), actionRef ? transaction.get(actionRef) : Promise.resolve(null),
      ...coverageRows.map((row) => transaction.get(row.ref)),
    ]);
    if (actionRef && !ownsAction(actionSnapshot, actionClaimToken, now)) return false;
    if (!intentSnapshot.exists || intentSnapshot.data().claimToken !== claimToken || intentSnapshot.data().status !== "sending") return false;
    const updatedAt = timestamp();
    transaction.set(ref, { status, failureClassification, reviewReason, nextAttemptAt, safeToRetryUntil,
      ...(providerMessageId ? { providerMessageId } : {}),
      ...(clearProviderDispatchClaim ? { providerDispatchClaimToken: null, providerDispatchClaimedAt: null } : {}),
      lastError, ...(status !== "unknown" ? { claimToken: null, sendLeaseExpiresAt: null } : {}),
      updatedAt }, { merge: true });
    for (let index = 0; index < coverageRows.length; index += 1) {
      const current = coverageSnapshots[index].exists ? coverageSnapshots[index].data() : null;
      if (current?.claimToken !== claimToken) continue;
      transaction.set(coverageRows[index].ref, { status, failureClassification, reviewReason, nextAttemptAt,
        ...(clearProviderDispatchClaim ? { providerDispatchClaimToken: null, providerDispatchClaimedAt: null } : {}),
        ...(status !== "unknown" ? { claimToken: null, sendLeaseExpiresAt: null } : {}),
        updatedAt }, { merge: true });
    }
    return true;
  });
