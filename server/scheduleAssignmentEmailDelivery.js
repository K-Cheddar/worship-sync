import { deliveryKey } from "./notificationLedger.js";
import { readAssignmentCellHolderId, readAssignmentResponse } from "./scheduleResponses.js";
import { replacementVacancyClaimId, replacementVacancyGeneration } from "./replacementInvitationIdentity.js";
import { scheduleCommunicationContentForCoverage } from "./scheduleCommunicatedState.js";

export const scheduleAssignmentEmailIdentity = ({ churchId, scheduleId, memberId, email = "", slots,
  purpose = "schedule_assignment_email_notification", operationId = "", hashValue }) => {
  const slotKeys = [...new Set((slots || []).map((slot) => `${slot.occurrenceId}#${slot.cellKey}` +
    (slot.assignmentGeneration ? `#${slot.assignmentGeneration}` : "")))].sort();
  const coverageHash = hashValue(JSON.stringify(slotKeys));
  const recipientHash = hashValue(String(email || "").trim().toLowerCase());
  const logical = [churchId, scheduleId, memberId, purpose, ...(operationId ? [operationId] : []),
    "email", recipientHash, coverageHash].join("|");
  const idempotencyKey = hashValue(logical);
  return {
    intentId: hashValue(`${churchId}|notification-intent|${idempotencyKey}`),
    idempotencyKey,
    providerIdempotencyKey: hashValue(`resend|${logical}`),
    coverageHash,
  };
};

/** A channel- and destination-independent fence for one volunteer responsibility. */
export const scheduleAssignmentReservationRows = ({ churchId, scheduleId, memberId, slots = [], hashValue,
  collections, db, schedule = null }) => [...new Map(slots.map((slot) => {
    const occurrenceId = String(slot.occurrenceId || slot.coverageOccurrenceId || "");
    const logicalOccurrenceId = String(slot.logicalOccurrenceId || occurrenceId);
    const cellKey = String(slot.cellKey || "");
    const assignmentCreatedAt = String(slot.assignmentCreatedAt ||
      schedule?.primaryAssignmentCreatedAt?.[occurrenceId]?.[cellKey] || "");
    const assignmentGeneration = String(slot.assignmentGeneration || (assignmentCreatedAt && memberId
      ? hashValue(JSON.stringify([memberId, assignmentCreatedAt])) : ""));
    const id = hashValue(`${churchId}|${scheduleId}|schedule_assignment_reservation|${memberId}|${logicalOccurrenceId}|${cellKey}|${assignmentGeneration}`);
    return [id, { id, churchId, scheduleId, memberId, occurrenceId, logicalOccurrenceId, cellKey, assignmentGeneration,
      assignmentCreatedAt,
      ref: db.collection(collections.notificationDeliveries).doc(id) }];
  }))].map(([, row]) => row);

/** Return the durable reservation records to write, or null when another active operation owns a slot. */
export const scheduleAssignmentReservationClaim = ({ rows = [], snapshots = [], ownerOperationId,
  intentId, channel, purpose, state = "sending", timestamp, expiresAt = null }) => {
  const writes = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const snapshot = snapshots[index];
    const current = snapshot?.exists ? snapshot.data() : null;
    const sameOwner = current?.ownerOperationId === ownerOperationId && current?.intentId === intentId;
    const reviewedTakeover = state === "preparing" && purpose === "schedule_change" && current?.state === "accepted";
    const terminalTakeover = state === "preparing" && ["failed", "suppressed", "released"].includes(String(current?.state || ""));
    if (current && !sameOwner && !reviewedTakeover && !terminalTakeover) return null;
    if (sameOwner && !reservationTransitionAllowed(current.state, state)) return null;
    writes.push({ row, data: { churchId: row.churchId || "", scheduleId: row.scheduleId || "",
      recipientId: row.memberId || "", occurrenceId: row.occurrenceId,
      logicalOccurrenceId: row.logicalOccurrenceId, cellKey: row.cellKey,
      assignmentGeneration: row.assignmentGeneration, ownerOperationId, intentId,
      channel, purpose, state, expiresAt: state === "preparing" ? expiresAt : null,
      acceptedAt: current?.acceptedAt || null, updatedAt: timestamp } });
  }
  return writes;
};

const reservationTransitions = {
  preparing: new Set(["authorized", "released", "sending", "suppressed", "failed", "unknown", "review_required"]),
  queued: new Set(["authorized", "released", "sending", "suppressed", "failed"]),
  authorized: new Set(["sending", "accepted", "failed", "suppressed", "retryable_failure", "review_required", "unknown"]),
  sending: new Set(["accepted", "failed", "suppressed", "retryable_failure", "review_required", "unknown"]),
  retryable_failure: new Set(["sending", "accepted", "failed", "suppressed", "review_required", "unknown"]),
  unknown: new Set(["accepted"]),
  review_required: new Set(["accepted"]),
  accepted: new Set(),
  failed: new Set(["sending"]),
  suppressed: new Set(["sending"]),
  released: new Set(["preparing", "sending"]),
};

const reservationTransitionAllowed = (from, to) => from === to || reservationTransitions[String(from || "")]?.has(to) === true;

/** Permit only the other explicitly authorized initial-publication channel for this exact assignment. */
export const isAuthorizedInitialPublicationChannelHandoff = (current, row, {
  ownerOperationId, intentId, channel, purpose, explicitlyAuthorizedBothChannels = false,
} = {}) => {
  if (!explicitlyAuthorizedBothChannels || current?.state !== "accepted" ||
      current.ownerOperationId !== ownerOperationId || current.intentId !== intentId ||
      !row?.assignmentGeneration || current.assignmentGeneration !== row.assignmentGeneration) return false;
  const email = purpose === "schedule_assignment_email_notification" && channel === "email";
  const sms = purpose === "schedule_initial_notification" && channel === "sms";
  return (email && current.channel === "sms" && current.purpose === "schedule_initial_notification") ||
    (sms && current.channel === "email" && current.purpose === "schedule_assignment_email_notification");
};

const reservationOwnerIsActive = (snapshot) => Boolean(snapshot?.exists &&
  !["completed", "sent", "failed", "cancelled", "canceled", "review_required", "suppressed"]
    .includes(String(snapshot.data()?.state || "")));

/** Claim an exact assignment scope in bounded transactions before authorization or provider dispatch. */
export const claimScheduleAssignmentReservations = async ({ db, rows = [], ownerOperationId, intentId,
  channel, purpose, timestamp, state = "authorized", leaseMs = 5 * 60_000, now = () => new Date(),
  actionRefForId = null, actionClaimToken = null, requireActionClaim = false,
  releasePreparingOnConflict = false, explicitlyAuthorizedBothChannels = false, batchSize = 100 } = {}) => {
  const sortedRows = [...rows].sort((left, right) => left.id.localeCompare(right.id));
  const claimed = [];
  const batchLimit = Math.max(1, Math.min(100, Math.floor(Number(batchSize) || 100)));
  const stamp = typeof timestamp === "function" ? timestamp : () => timestamp || now().toISOString();
  const release = async () => {
    for (let offset = 0; offset < claimed.length; offset += batchLimit) {
      const chunk = claimed.slice(offset, offset + batchLimit);
      await db.runTransaction(async (transaction) => {
        const ownerRef = actionRefForId?.(ownerOperationId);
        const [ownerSnapshot, ...snapshots] = await Promise.all([
          ownerRef ? transaction.get(ownerRef) : Promise.resolve(null),
          ...chunk.map((row) => transaction.get(row.ref)),
        ]);
        if (releasePreparingOnConflict && ownerRef && !ownsAction(ownerSnapshot, actionClaimToken, now)) return;
        if (!releasePreparingOnConflict && ownerSnapshot?.exists) return;
        snapshots.forEach((snapshot, index) => {
          const current = snapshot.exists ? snapshot.data() : null;
          if (current?.ownerOperationId !== ownerOperationId || current.intentId !== intentId || current.state !== "preparing") return;
          transaction.set(chunk[index].ref, { state: "released", expiresAt: null, updatedAt: stamp() }, { merge: true });
        });
      });
    }
  };
  for (let offset = 0; offset < sortedRows.length; offset += batchLimit) {
    const chunk = sortedRows.slice(offset, offset + batchLimit);
    const result = await db.runTransaction(async (transaction) => {
      const snapshots = await Promise.all(chunk.map((row) => transaction.get(row.ref)));
      const currentOwnerRef = actionRefForId?.(ownerOperationId);
      const ownerIds = [...new Set(snapshots.flatMap((snapshot) => {
        const data = snapshot.exists ? snapshot.data() : null;
        const expiredPreparing = data?.state === "preparing" && Date.parse(data.expiresAt || "") <= now().getTime();
        const releasedSameOwner = data?.state === "released" && data.ownerOperationId === ownerOperationId && state === "preparing";
        return (expiredPreparing && data.ownerOperationId !== ownerOperationId || releasedSameOwner) && data.ownerOperationId
          ? [data.ownerOperationId] : [];
      }))];
      const [currentOwnerSnapshot, ...ownerSnapshots] = await Promise.all([
        currentOwnerRef ? transaction.get(currentOwnerRef) : Promise.resolve(null),
        ...ownerIds.map((id) => {
          const ref = actionRefForId?.(id);
          return ref ? transaction.get(ref) : Promise.resolve(null);
        }),
      ]);
      if (requireActionClaim && !ownsAction(currentOwnerSnapshot, actionClaimToken, now)) return false;
      const owners = new Map(ownerIds.map((id, index) => [id, ownerSnapshots[index]]));
      const writes = [];
      for (let index = 0; index < chunk.length; index += 1) {
        const row = chunk[index];
        const snapshot = snapshots[index];
        const current = snapshot.exists ? snapshot.data() : null;
        const sameOwner = current?.ownerOperationId === ownerOperationId && current?.intentId === intentId;
        const sameDelivery = sameOwner && current?.channel === channel && current?.purpose === purpose;
        const terminal = ["accepted", "failed", "suppressed", "released"].includes(String(current?.state || ""));
        const authorizedChannelHandoff = !sameDelivery && isAuthorizedInitialPublicationChannelHandoff(current, row, {
          ownerOperationId, intentId, channel, purpose, explicitlyAuthorizedBothChannels,
        });
        let expiredOwnerComplete = false;
        if (current?.state === "preparing" && Date.parse(current.expiresAt || "") <= now().getTime() &&
            current.ownerOperationId !== ownerOperationId) {
          const owner = owners.get(current.ownerOperationId);
          expiredOwnerComplete = !reservationOwnerIsActive(owner);
        }
        // Only a freshly reviewed schedule-change operation may replace an
        // accepted reservation, and only at the preparation boundary. The
        // accepted receipt itself stays in the coverage ledger and acceptedAt
        // remains on the shared reservation as historical evidence.
        const canTakeOverAccepted = current?.state === "accepted" && state === "preparing" &&
          (purpose === "schedule_change" || authorizedChannelHandoff);
        const canTakeOverOtherTerminal = ["failed", "suppressed", "released"].includes(String(current?.state || "")) && state === "preparing";
        if (current && !sameDelivery && !canTakeOverAccepted && !canTakeOverOtherTerminal && !expiredOwnerComplete) return false;
        if (current && !sameDelivery && (canTakeOverAccepted || canTakeOverOtherTerminal || expiredOwnerComplete) &&
            current?.state === "preparing" && owners.get(current.ownerOperationId)?.exists &&
            reservationOwnerIsActive(owners.get(current.ownerOperationId))) return false;
        if (sameOwner && current?.state === "released" && state === "preparing" && owners.get(ownerOperationId)?.exists) return false;
        const preserveExistingState = sameDelivery && !(current?.state === "released" && state === "preparing") &&
          ["preparing", "authorized"].includes(state) &&
          ["accepted", "unknown", "review_required", "sending", "retryable_failure", "failed", "suppressed", "released", "authorized"]
            .includes(current?.state);
        const effectiveState = preserveExistingState ? current.state : state;
        if (current && sameDelivery && effectiveState !== current.state && !reservationTransitionAllowed(current.state, effectiveState)) return false;
        if (current && sameDelivery && effectiveState === current.state && current.state !== "preparing") continue;
        if (current && !sameDelivery && !reservationTransitionAllowed(current.state, effectiveState) && !terminal && !expiredOwnerComplete) return false;
        writes.push({ row, data: {
          churchId: row.churchId, scheduleId: row.scheduleId, recipientId: row.memberId,
          occurrenceId: row.occurrenceId, logicalOccurrenceId: row.logicalOccurrenceId,
          cellKey: row.cellKey, assignmentGeneration: row.assignmentGeneration,
          ownerOperationId, intentId, channel, purpose, state: effectiveState,
          expiresAt: effectiveState === "preparing" ? new Date(now().getTime() + leaseMs).toISOString() : null,
          // Keep acceptance evidence when a freshly reviewed operation takes
          // ownership of this assignment for a later update.
          acceptedAt: current?.acceptedAt || null,
          updatedAt: stamp(),
        } });
      }
      for (const write of writes) transaction.set(write.row.ref, write.data, { merge: true });
      return true;
    });
    if (!result) {
      await release();
      return false;
    }
    claimed.push(...chunk);
  }
  return true;
};

/** Move or release only reservations still owned by this operation and intent. */
export const updateScheduleAssignmentReservationState = async ({ db, rows = [], ownerOperationId,
  intentId, state, timestamp, batchSize = 100, onlyFromStates = null,
  actionRef = null, actionClaimToken = null, now = () => new Date(), blockIfActionExistsRef = null } = {}) => {
  const stamp = timestamp || new Date().toISOString();
  const expectedStates = onlyFromStates ? new Set(onlyFromStates) : null;
  for (let offset = 0; offset < rows.length; offset += Math.max(1, Math.min(100, batchSize))) {
    const chunk = rows.slice(offset, offset + Math.max(1, Math.min(100, batchSize)));
    await db.runTransaction(async (transaction) => {
      const [actionSnapshot, blockedOwnerSnapshot, ...snapshots] = await Promise.all([
        actionRef ? transaction.get(actionRef) : Promise.resolve(null),
        blockIfActionExistsRef ? transaction.get(blockIfActionExistsRef) : Promise.resolve(null),
        ...chunk.map((row) => transaction.get(row.ref)),
      ]);
      if (actionRef && !ownsAction(actionSnapshot, actionClaimToken, now)) return;
      if (blockedOwnerSnapshot?.exists) return;
      snapshots.forEach((snapshot, index) => {
        if (!snapshot.exists || snapshot.data().ownerOperationId !== ownerOperationId ||
            snapshot.data().intentId !== intentId || expectedStates && !expectedStates.has(snapshot.data().state) ||
            !reservationTransitionAllowed(snapshot.data().state, state)) return;
        transaction.set(chunk[index].ref, { state, expiresAt: null,
          ...(state === "accepted" ? { acceptedAt: stamp } : {}), updatedAt: stamp }, { merge: true });
      });
    });
  }
};

const reservationAssignmentKey = (row) => `${row.logicalOccurrenceId || row.occurrenceId}\u0000${row.cellKey}\u0000${row.assignmentGeneration || ""}`;
const reservationIsTerminal = (state) => ["accepted", "failed", "suppressed", "released"].includes(String(state || ""));
const snapshotsForReservations = (snapshots, count) => count ? snapshots.slice(-count) : [];
const reservationStateForEmailOutcome = (status) => ({ sent: "accepted", suppressed: "suppressed", failed: "failed",
  retryable_failure: "retryable_failure", review_required: "review_required", unknown: "unknown" }[status] || "released");
const writeOwnedReservationState = ({ transaction, rows, snapshots, ownerOperationId, intentId, state, timestamp }) => {
  for (let index = 0; index < rows.length; index += 1) {
    const current = snapshots[index]?.exists ? snapshots[index].data() : null;
    if (current?.ownerOperationId !== ownerOperationId || current?.intentId !== intentId ||
        !reservationTransitionAllowed(current.state, state)) continue;
    transaction.set(rows[index].ref, { state, expiresAt: null,
      ...(state === "accepted" ? { acceptedAt: timestamp } : {}), updatedAt: timestamp }, { merge: true });
  }
};

export const scheduleAssignmentCoverageRows = ({ churchId, scheduleId, recipientEmail, memberId, slots, hashValue,
  collections, db, event = "schedule.assigned", coverageRecipient = recipientEmail, schedule = null }) => (slots || []).map((slot) => {
  const coverageOccurrenceId = String(slot.coverageOccurrenceId || slot.occurrenceId || "");
  const assignmentCreatedAt = String(slot.assignmentCreatedAt ||
    schedule?.primaryAssignmentCreatedAt?.[slot.occurrenceId]?.[slot.cellKey] || "");
  const assignmentGeneration = String(slot.assignmentGeneration || (assignmentCreatedAt && memberId
    ? hashValue(JSON.stringify([memberId, assignmentCreatedAt])) : ""));
  const occurrenceIdentity = `${coverageOccurrenceId}#${slot.cellKey}${assignmentGeneration ? `#${assignmentGeneration}` : ""}`;
  const key = deliveryKey({ recipient: coverageRecipient, event, subject: scheduleId,
    occurrence: occurrenceIdentity });
  const id = hashValue(`${churchId}|${key}`);
  return {
    ref: db.collection(collections.notificationDeliveries).doc(id), id, deliveryKey: key,
    recipientId: memberId, occurrenceId: slot.occurrenceId, cellKey: slot.cellKey,
    coverageOccurrenceId, event, deliveryRecipient: coverageRecipient,
    ...(assignmentGeneration ? { assignmentGeneration, assignmentCreatedAt } : {}),
    ...(slot.logicalOccurrenceId ? { logicalOccurrenceId: slot.logicalOccurrenceId } : {}),
    ...(slot.positionId ? { positionId: slot.positionId } : {}),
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

/** Assignment coverage is a per-channel fact; an accepted text does not cover an email. */
export const isScheduleAssignmentCoverageAcceptedForChannel = (row, recipientId, channel) => {
  if (!isScheduleAssignmentCoverageAccepted(row, recipientId)) return false;
  if (Array.isArray(row.acceptedChannels)) return row.acceptedChannels.includes(channel);
  if (Array.isArray(row.acceptedReceipts) && row.acceptedReceipts.length) {
    return row.acceptedReceipts.some((receipt) => receipt?.channel === channel &&
      (!receipt.memberId || receipt.memberId === recipientId) &&
      (!receipt.recipientId || receipt.recipientId === recipientId));
  }
  return !row.channel || row.channel === channel;
};

export const acceptedScheduleAssignmentCoveragePatch = ({ current = {}, recipientId, channel, purpose, event,
  intentId, attemptId = "", providerMessageId, acceptedAt, communicationContent = null }) => {
  const legacyReceipts = !Array.isArray(current.acceptedReceipts) && current.providerMessageId ? [{
    channel: current.channel || "email", purpose: current.purpose || current.intentType || "schedule_assignment_email_notification",
    event: current.event || event, intentId: current.intentId || "", attemptId: current.attemptId || "",
    providerMessageId: current.providerMessageId, acceptedAt: current.providerAcceptedAt || current.sentAt || "",
  }] : [];
  const receipts = [...(current.acceptedReceipts?.length ? current.acceptedReceipts : legacyReceipts)];
  const receiptKey = String(attemptId || `${intentId}|${providerMessageId}`);
  if (!receipts.some((row) => String(row.attemptId || `${row.intentId}|${row.providerMessageId}`) === receiptKey)) {
    receipts.push({ channel, purpose, event, intentId, attemptId, providerMessageId, acceptedAt,
      ...(communicationContent?.contentFingerprint ? { contentFingerprint: communicationContent.contentFingerprint } : {}) });
  }
  const communicatedPurposes = new Set([
    "schedule_assignment_email_notification", "schedule_initial_notification",
    "schedule_change_assignment_update", "schedule_change_assignment_removal", "schedule_change_service_update",
  ]);
  const communicationMatches = communicationContent && communicationContent.recipientId === recipientId &&
    communicationContent.channel === channel && communicationContent.purpose === purpose &&
    communicatedPurposes.has(purpose) && communicationContent.assignment?.recipientId === recipientId &&
    String(communicationContent.assignment?.assignmentGeneration || "") ===
      String(coverageAssignmentGeneration(current, communicationContent) || "");
  const currentByChannel = current.communicatedContentByChannel && typeof current.communicatedContentByChannel === "object"
    ? current.communicatedContentByChannel : {};
  const currentContent = currentByChannel[channel];
  const dispatchTime = (content) => {
    const value = content?.dispatchedAt || content?.dispatchAuthorizedAt || "";
    const parsed = Date.parse(value);
    return value && Number.isFinite(parsed) ? parsed : null;
  };
  const incomingDispatchAt = dispatchTime(communicationContent);
  const previousDispatchAt = dispatchTime(currentContent);
  const sameContent = Boolean(communicationContent?.contentFingerprint &&
    currentContent?.contentFingerprint === communicationContent.contentFingerprint);
  const mayAdvanceContent = sameContent || !currentContent ||
    incomingDispatchAt !== null && previousDispatchAt !== null && incomingDispatchAt > previousDispatchAt;
  const shouldAdvanceContent = Boolean(communicationMatches && mayAdvanceContent);
  return {
    status: "sent",
    acceptedMembers: [...new Set([...(current.acceptedMembers || []),
      ...((current.recipientId || current.memberId) ? [current.recipientId || current.memberId] : []), recipientId])],
    acceptedChannels: [...new Set([...(current.acceptedChannels || []), channel])],
    acceptedReceipts: receipts,
    intentId: current.intentId || intentId,
    ...(current.attemptId ? { attemptId: current.attemptId } : attemptId ? { attemptId } : {}),
    providerMessageId: current.providerMessageId || providerMessageId,
    providerAcceptedAt: current.providerAcceptedAt || acceptedAt,
    sentAt: current.sentAt || acceptedAt,
    channel: current.channel || channel,
    purpose: current.purpose || purpose,
    event: current.event || event,
    ...(shouldAdvanceContent ? { communicatedContentByChannel: {
      ...currentByChannel,
      [channel]: {
        ...(sameContent ? communicationContent : {}),
        ...(sameContent ? currentContent : communicationContent),
        ...(sameContent && !currentContent?.dispatchedAt && communicationContent?.dispatchedAt
          ? { dispatchedAt: communicationContent.dispatchedAt } : {}),
        ...(sameContent && !currentContent?.dispatchAuthorizedAt && communicationContent?.dispatchAuthorizedAt
          ? { dispatchAuthorizedAt: communicationContent.dispatchAuthorizedAt } : {}),
        acceptedAt,
        providerAccepted: true,
        deliveryConfirmed: channel === "sms" && (communicationContent.deliveryConfirmed === true ||
          currentContent?.contentFingerprint === communicationContent.contentFingerprint && currentContent?.deliveryConfirmed === true),
        intentId,
        attemptId,
        providerMessageId,
      },
    } } : {}),
  };
};

const coverageAssignmentGeneration = (current, communicationContent) => current.assignmentGeneration ||
  communicationContent.assignment.assignmentGeneration || "";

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
  allowKnownFailedRetry = false, allowPreviouslyAccepted = false }) => db.runTransaction(async (transaction) => {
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
    const acceptedByThisIntent = Array.isArray(row?.acceptedReceipts) &&
      row.acceptedReceipts.some((receipt) => receipt?.intentId === ref.id && receipt?.channel === "email" &&
        (!receipt.recipientId || receipt.recipientId === recipientId));
    if (acceptedByThisIntent || !allowPreviouslyAccepted &&
        isScheduleAssignmentCoverageAcceptedForChannel(row, recipientId, "email")) continue;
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
      event: row.event || intent.coverageEvent || "schedule.assigned", subject: intent.scheduleId || intent.sourceId || "",
      occurrence: `${row.coverageOccurrenceId || row.occurrenceId}#${row.cellKey}`, status: "sending", claimToken,
      intentId: ref.id, sendLeaseExpiresAt: leaseExpiresAt, updatedAt: timestamp(),
      ...(acceptedMembers ? { acceptedMembers } : {}),
      ...(snapshot ? {} : { createdAt: timestamp() }) }, { merge: true });
  }
  transaction.set(ref, { status: "sending", claimToken, sendLeaseExpiresAt: leaseExpiresAt,
    attemptCount, firstAttemptAt: intent.firstAttemptAt || timestamp(),
    assignmentCoverage: sendRows.map(({ row }) => ({ id: row.id, occurrenceId: row.occurrenceId,
      coverageOccurrenceId: row.coverageOccurrenceId || row.occurrenceId, cellKey: row.cellKey,
      ...(row.logicalOccurrenceId ? { logicalOccurrenceId: row.logicalOccurrenceId } : {}),
      ...(row.positionId ? { positionId: row.positionId } : {}),
      ...(row.assignmentGeneration ? { assignmentGeneration: row.assignmentGeneration,
        assignmentCreatedAt: row.assignmentCreatedAt } : {}) })),
    updatedAt: timestamp() }, { merge: true });
  return { terminal: "claimed", leaseExpiresAt, toSendRows: sendRows.map(({ row }) => row) };
});

/** Record provider evidence and all covered assignment identities in one transaction. */
export const acceptScheduleAssignmentEmail = async ({ db, ref, coverageRows, recipientId, claimToken,
  providerMessageId, timestamp, buildConfirmationFollowUpWork = null, resolveIntentPatch = null,
  reservationRows = [], reservationOwnerOperationId = "", reservationIntentId = "" }) => db.runTransaction(async (transaction) => {
  const [intentSnapshot, ...coverageSnapshots] = await Promise.all([
    transaction.get(ref), ...coverageRows.map((row) => transaction.get(row.ref)),
    ...reservationRows.map((row) => transaction.get(row.ref)),
  ]);
  if (!intentSnapshot.exists) return false;
  const intent = intentSnapshot.data();
  const lateAcceptance = intent.status === "unknown" &&
    intent.failureClassification === "interrupted_after_dispatch_claim";
  if (intent.claimToken !== claimToken || (intent.status !== "sending" && !lateAcceptance)) return false;
  const acceptedAt = timestamp();
  const reservationSnapshots = snapshotsForReservations(coverageSnapshots, reservationRows.length);
  const followUpWork = typeof buildConfirmationFollowUpWork === "function"
    ? await buildConfirmationFollowUpWork({ transaction, db, intent, coverageRows, recipientId, acceptedAt, providerMessageId })
    : null;
  const existingFollowUp = followUpWork?.ref ? await transaction.get(followUpWork.ref) : null;
  const intentPatch = typeof resolveIntentPatch === "function"
    ? resolveIntentPatch({ intent, acceptedAt, providerMessageId }) || {}
    : {};
  transaction.set(ref, { status: "sent", providerMessageId, providerAcceptedAt: acceptedAt, sentAt: acceptedAt,
    failureClassification: null, reviewReason: null, claimToken: null, sendLeaseExpiresAt: null, updatedAt: acceptedAt,
    ...intentPatch },
  { merge: true });
  for (let index = 0; index < coverageRows.length; index += 1) {
    const current = coverageSnapshots[index].exists ? coverageSnapshots[index].data() : {};
    const communicationContent = scheduleCommunicationContentForCoverage(intent.communicationContentSnapshot, coverageRows[index]);
    const acceptedEvidence = acceptedScheduleAssignmentCoveragePatch({ current, recipientId,
      channel: intent.channel || "email", purpose: communicationContent?.purpose || intent.intentType || "schedule_assignment_email_notification",
      event: coverageRows[index].event || "schedule.assigned", intentId: ref.id,
      attemptId: intent.attemptId || "", providerMessageId, acceptedAt,
      communicationContent });
    transaction.set(coverageRows[index].ref, { ...acceptedEvidence, recipientId,
      ...(coverageRows[index].logicalOccurrenceId ? { logicalOccurrenceId: coverageRows[index].logicalOccurrenceId } : {}),
      ...(coverageRows[index].positionId ? { positionId: coverageRows[index].positionId } : {}),
      ...(coverageRows[index].assignmentGeneration ? { assignmentGeneration: coverageRows[index].assignmentGeneration,
        assignmentCreatedAt: coverageRows[index].assignmentCreatedAt } : {}),
      claimToken: null, sendLeaseExpiresAt: null,
      updatedAt: acceptedAt }, { merge: true });
  }
  writeOwnedReservationState({ transaction, rows: reservationRows, snapshots: reservationSnapshots,
    ownerOperationId: reservationOwnerOperationId, intentId: reservationIntentId, state: "accepted", timestamp: acceptedAt });
  if (followUpWork?.ref && followUpWork.data) {
    if (!existingFollowUp?.exists) transaction.create(followUpWork.ref, followUpWork.data);
    else {
      const current = existingFollowUp.data();
      if (["pending", "retryable_failure"].includes(current.state) && !current.followUpIntentId) {
        const coverageById = new Map([...(current.initialAssignmentCoverage || []), ...followUpWork.data.initialAssignmentCoverage]
          .map((row) => [row.id, row]));
        const receiptByIntent = new Map([...(current.initialReceipts || []), ...(followUpWork.data.initialReceipts || [])]
          .map((row) => [row.intentId, row]));
        const acceptedChannels = [...new Set([...(current.initialAcceptedChannels || []),
          ...(followUpWork.data.initialAcceptedChannels || [])])];
        transaction.set(followUpWork.ref, { initialAssignmentCoverage: [...coverageById.values()].slice(0, 400),
          initialReceipts: [...receiptByIntent.values()].slice(0, 4), initialAcceptedChannels: acceptedChannels,
          updatedAt: acceptedAt,
          result: { ...current.result, assignmentCount: Math.min(400, coverageById.size) } }, { merge: true });
      }
    }
  }
  return true;
});

/** Adopt an authenticated provider receipt that arrived after a send was marked uncertain. */
export const acceptLateScheduleAssignmentEmailReceipt = async ({ db, ref, coverageRows, recipientId,
  providerMessageId, timestamp, resolveIntentPatch = null, reservationRows = [],
  reservationOwnerOperationId = "", reservationIntentId = "" }) => db.runTransaction(async (transaction) => {
  const [intentSnapshot, ...coverageSnapshots] = await Promise.all([
    transaction.get(ref), ...coverageRows.map((row) => transaction.get(row.ref)),
    ...reservationRows.map((row) => transaction.get(row.ref)),
  ]);
  if (!intentSnapshot.exists || !providerMessageId) return false;
  const intent = intentSnapshot.data();
  if (intent.status === "sent") return intent.providerMessageId === providerMessageId;
  if (!["sending", "unknown", "review_required"].includes(intent.status) || !intent.providerDispatchClaimedAt) return false;
  if (intent.providerMessageId && intent.providerMessageId !== providerMessageId) return false;

  const acceptedAt = timestamp();
  const reservationSnapshots = snapshotsForReservations(coverageSnapshots, reservationRows.length);
  const intentPatch = typeof resolveIntentPatch === "function"
    ? await resolveIntentPatch({ transaction, db, intent, acceptedAt, providerMessageId }) || {}
    : {};
  transaction.set(ref, { status: "sent", providerMessageId, providerAcceptedAt: acceptedAt, sentAt: acceptedAt,
    failureClassification: null, reviewReason: null, claimToken: null, sendLeaseExpiresAt: null,
    updatedAt: acceptedAt, ...intentPatch }, { merge: true });
  for (let index = 0; index < coverageRows.length; index += 1) {
    const current = coverageSnapshots[index].exists ? coverageSnapshots[index].data() : null;
    if (current && ((current.churchId && current.churchId !== intent.churchId) ||
        (current.subject && current.subject !== (intent.scheduleId || intent.sourceId)) ||
        (current.event && current.event !== (coverageRows[index].event || current.event)) ||
        (current.recipientId || current.memberId) && (current.recipientId || current.memberId) !== recipientId ||
        current.assignmentGeneration && current.assignmentGeneration !== coverageRows[index].assignmentGeneration)) continue;
    const communicationContent = scheduleCommunicationContentForCoverage(intent.communicationContentSnapshot, coverageRows[index]);
    const acceptedEvidence = acceptedScheduleAssignmentCoveragePatch({ current: current || {}, recipientId,
      channel: intent.channel || "email", purpose: communicationContent?.purpose || intent.intentType || "schedule_assignment_email_notification",
      event: coverageRows[index].event || current?.event || "schedule.assigned", intentId: ref.id,
      attemptId: intent.attemptId || "", providerMessageId, acceptedAt,
      communicationContent });
    transaction.set(coverageRows[index].ref, { ...acceptedEvidence, recipientId,
      ...(coverageRows[index].logicalOccurrenceId ? { logicalOccurrenceId: coverageRows[index].logicalOccurrenceId } : {}),
      ...(coverageRows[index].positionId ? { positionId: coverageRows[index].positionId } : {}),
      ...(coverageRows[index].assignmentGeneration ? { assignmentGeneration: coverageRows[index].assignmentGeneration,
        assignmentCreatedAt: coverageRows[index].assignmentCreatedAt } : {}),
      claimToken: null, sendLeaseExpiresAt: null, updatedAt: acceptedAt }, { merge: true });
  }
  writeOwnedReservationState({ transaction, rows: reservationRows, snapshots: reservationSnapshots,
    ownerOperationId: reservationOwnerOperationId, intentId: reservationIntentId, state: "accepted", timestamp: acceptedAt });
  return true;
});

/** Adopt a late invitation receipt while keeping its current vacancy generation authoritative. */
export const acceptLateReplacementInvitationEmailReceipt = ({ db, ref, coverageRows, recipientId,
  providerMessageId, timestamp, collections, hashValue }) => acceptLateScheduleAssignmentEmailReceipt({
  db, ref, coverageRows, recipientId, providerMessageId, timestamp,
  resolveIntentPatch: async ({ transaction, intent, acceptedAt }) => {
    const terminalStates = ["accepted", "declined", "expired", "canceled", "obsolete"];
    if (terminalStates.includes(intent.replacementState)) return {};
    const claimId = intent.vacancyClaimId || replacementVacancyClaimId({
      churchId: intent.churchId, scheduleId: intent.sourceId, occurrenceId: intent.occurrenceId,
      cellKey: intent.cellKey, hashValue,
    });
    const claimRef = db.collection(collections.notificationBatches).doc(claimId);
    const scheduleRef = db.collection(collections.teamSchedules).doc(intent.sourceId);
    const [latestIntentSnapshot, claimSnapshot, scheduleSnapshot] = await Promise.all([
      transaction.get(ref), transaction.get(claimRef), transaction.get(scheduleRef),
    ]);
    const latestIntent = latestIntentSnapshot.exists ? latestIntentSnapshot.data() : null;
    const claim = claimSnapshot.exists ? claimSnapshot.data() : null;
    const schedule = scheduleSnapshot.exists ? scheduleSnapshot.data() : null;
    if (!latestIntent || latestIntent.intentType !== "replacement_request" || latestIntent.churchId !== intent.churchId) return {};
    if (terminalStates.includes(latestIntent.replacementState)) return {};
    const occurrence = (schedule?.occurrences || []).find((row) => row?.occurrenceId === latestIntent.occurrenceId);
    const holderId = readAssignmentCellHolderId(schedule?.assignments?.[latestIntent.occurrenceId]?.[latestIntent.cellKey]);
    const response = readAssignmentResponse(schedule?.responses?.[latestIntent.occurrenceId]?.[latestIntent.cellKey], holderId);
    const generation = replacementVacancyGeneration({ schedule, occurrenceId: latestIntent.occurrenceId,
      cellKey: latestIntent.cellKey, hashValue });
    const expiresAt = Date.parse(latestIntent.expiresAt || "");
    const serviceStartsAt = Date.parse(occurrence?.startsAt || "");
    const acceptedAtMs = Date.parse(acceptedAt);
    const expired = (Number.isFinite(expiresAt) && expiresAt <= acceptedAtMs) ||
      (Number.isFinite(serviceStartsAt) && serviceStartsAt <= acceptedAtMs);
    const current = Boolean(schedule && schedule.churchId === intent.churchId && !schedule.archivedAt && schedule.published !== false &&
      occurrence && holderId === latestIntent.originalMemberId && response.response === "declined" &&
      generation === latestIntent.vacancyGeneration && claim?.intentId === ref.id && claim.memberId === latestIntent.memberId &&
      claim.status !== "released" && !claim.releasedAt);
    if (current && !expired) {
      return { replacementState: "awaiting_response", replacementStateReason: "email_provider_receipt" };
    }
    if (claim?.intentId === ref.id) transaction.set(claimRef, { status: "released", releasedAt: acceptedAt }, { merge: true });
    return {
      replacementState: expired ? "expired" : "obsolete",
      replacementStateReason: expired ? "provider_receipt_after_expiry" : "provider_receipt_after_vacancy_change",
      replacementResolvedAt: acceptedAt,
    };
  },
});

export const confirmScheduleAssignmentEmailDispatch = async ({ db, ref, coverageRows, actionRef = null, actionClaimToken = null,
  claimToken, allowManualFence = false, validateDispatch = null, dispatchAuthorizationPatch = {}, now = () => new Date(),
  reservationRows = [], reservationOwnerOperationId = "", reservationIntentId = "", reservationChannel = "email",
  reservationPurpose = "schedule_assignment_email_notification", explicitlyAuthorizedBothChannels = false }) => db.runTransaction(async (transaction) => {
  const [intentSnapshot, actionSnapshot, ...coverageSnapshots] = await Promise.all([
    transaction.get(ref), actionRef ? transaction.get(actionRef) : Promise.resolve(null),
    ...coverageRows.map((row) => transaction.get(row.ref)),
    ...reservationRows.map((row) => transaction.get(row.ref)),
  ]);
  const deliveryCoverageSnapshots = coverageSnapshots.slice(0, coverageRows.length);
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
  if (!deliveryCoverageSnapshots.every((snapshot) => {
    if (!snapshot.exists) return false;
    const coverage = snapshot.data();
    const leaseExpiresAt = Date.parse(coverage.sendLeaseExpiresAt || "");
    return coverage.status === "sending" && coverage.claimToken === claimToken &&
      Number.isFinite(leaseExpiresAt) && leaseExpiresAt > dispatchClaimedAtMs &&
      coverage.providerDispatchClaimToken !== claimToken;
  })) return false;
  if (typeof validateDispatch === "function" && !await validateDispatch({ transaction, intent })) return false;
  const timestamp = dispatchClaimedAt.toISOString();
  const reservationSnapshots = snapshotsForReservations(coverageSnapshots, reservationRows.length);
  if (reservationOwnerOperationId && reservationIntentId && reservationRows.length) {
    const allowedCoverage = new Set(coverageRows.map(reservationAssignmentKey));
    const claimRows = reservationRows.map((row, index) => ({ row, snapshot: reservationSnapshots[index] }))
      .filter(({ row }) => allowedCoverage.has(reservationAssignmentKey(row)));
    if (claimRows.length !== coverageRows.length) return false;
    if (claimRows.some(({ row, snapshot }) => {
      if (!snapshot?.exists) return false;
      const current = snapshot.data();
      const sameOwner = current.ownerOperationId === reservationOwnerOperationId && current.intentId === reservationIntentId;
      const availableTerminal = !sameOwner && ["failed", "suppressed", "released"].includes(String(current.state || ""));
      const authorizedChannelHandoff = isAuthorizedInitialPublicationChannelHandoff(current, row, {
        ownerOperationId: reservationOwnerOperationId, intentId: reservationIntentId,
        channel: reservationChannel, purpose: reservationPurpose, explicitlyAuthorizedBothChannels,
      });
      return !sameOwner && !availableTerminal ||
        (!reservationTransitionAllowed(current.state, "sending") && !authorizedChannelHandoff);
    })) return false;
    for (const { row, snapshot } of claimRows) {
      const current = snapshot?.exists ? snapshot.data() : null;
      const sameOwner = current?.ownerOperationId === reservationOwnerOperationId && current?.intentId === reservationIntentId;
      transaction.set(row.ref, { churchId: row.churchId, scheduleId: row.scheduleId,
        recipientId: row.memberId, occurrenceId: row.occurrenceId, logicalOccurrenceId: row.logicalOccurrenceId,
        cellKey: row.cellKey, assignmentGeneration: row.assignmentGeneration, ownerOperationId: reservationOwnerOperationId,
        intentId: reservationIntentId, channel: reservationChannel, purpose: reservationPurpose,
        state: "sending", expiresAt: null, ...(!sameOwner ? { acceptedAt: null } : {}), updatedAt: timestamp }, { merge: true });
    }
  }
  transaction.set(ref, { providerDispatchClaimToken: claimToken,
    providerDispatchClaimedAt: timestamp,
    ...(intent.communicationContentSnapshot ? { communicationContentSnapshot: {
      ...intent.communicationContentSnapshot,
      dispatchedAt: timestamp,
    } } : {}),
    updatedAt: timestamp, ...dispatchAuthorizationPatch }, { merge: true });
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
  providerMessageId = null, lastError = null, suppressionReason, clearProviderDispatchClaim = false,
  timestamp, resolveIntentPatch = null, reservationRows = [], reservationOwnerOperationId = "",
  reservationIntentId = "" }) =>
  db.runTransaction(async (transaction) => {
    const [intentSnapshot, actionSnapshot, ...coverageSnapshots] = await Promise.all([
      transaction.get(ref), actionRef ? transaction.get(actionRef) : Promise.resolve(null),
      ...coverageRows.map((row) => transaction.get(row.ref)),
      ...reservationRows.map((row) => transaction.get(row.ref)),
    ]);
    if (actionRef && !ownsAction(actionSnapshot, actionClaimToken, now)) return false;
    if (!intentSnapshot.exists || intentSnapshot.data().claimToken !== claimToken || intentSnapshot.data().status !== "sending") return false;
    const currentIntent = intentSnapshot.data();
    const updatedAt = timestamp();
    const reservationSnapshots = snapshotsForReservations(coverageSnapshots, reservationRows.length);
    const intentPatch = typeof resolveIntentPatch === "function"
      ? resolveIntentPatch({ intent: currentIntent, status, failureClassification, updatedAt }) || {}
      : {};
    transaction.set(ref, { status, failureClassification, reviewReason, nextAttemptAt, safeToRetryUntil,
      ...(suppressionReason !== undefined ? { suppressionReason } : {}),
      ...(providerMessageId ? { providerMessageId } : {}),
      ...(clearProviderDispatchClaim ? { providerDispatchClaimToken: null, providerDispatchClaimedAt: null } : {}),
      lastError, ...(status !== "unknown" ? { claimToken: null, sendLeaseExpiresAt: null } : {}),
      updatedAt, ...intentPatch }, { merge: true });
    for (let index = 0; index < coverageRows.length; index += 1) {
      const current = coverageSnapshots[index].exists ? coverageSnapshots[index].data() : null;
      if (current?.claimToken !== claimToken) continue;
      transaction.set(coverageRows[index].ref, { status, failureClassification, reviewReason, nextAttemptAt,
        ...(clearProviderDispatchClaim ? { providerDispatchClaimToken: null, providerDispatchClaimedAt: null } : {}),
        ...(status !== "unknown" ? { claimToken: null, sendLeaseExpiresAt: null } : {}),
        updatedAt }, { merge: true });
    }
    writeOwnedReservationState({ transaction, rows: reservationRows, snapshots: reservationSnapshots,
      ownerOperationId: reservationOwnerOperationId, intentId: reservationIntentId,
      state: reservationStateForEmailOutcome(status), timestamp: updatedAt });
    return true;
  });
