import { createHash } from "node:crypto";
import { replacementVacancyClaimId } from "./replacementInvitationIdentity.js";
import { scheduleAssignmentReservationRows, updateScheduleAssignmentReservationState } from "./scheduleAssignmentEmailDelivery.js";

export const SMS_DELIVERY_STATUSES = [
  "pending",
  "accepted",
  "sent",
  "delivered",
  "undelivered",
  "failed",
];

const STATUS_RANK = new Map([
  ["pending", 0],
  ["accepted", 1],
  ["sent", 2],
  ["delivered", 3],
  ["undelivered", 3],
  ["failed", 3],
]);

const FINAL_STATUSES = new Set(["delivered", "undelivered", "failed"]);

export const normalizeSmsDeliveryStatus = (value, fallback = "accepted") => {
  const status = String(value || "").trim().toLowerCase();
  return SMS_DELIVERY_STATUSES.includes(status) ? status : fallback;
};

/** Keep final provider callbacks from being regressed by delayed callbacks. */
export const nextSmsDeliveryStatus = (current, incoming) => {
  const currentStatus = normalizeSmsDeliveryStatus(current, "pending");
  const incomingStatus = normalizeSmsDeliveryStatus(incoming, currentStatus);
  if (currentStatus === incomingStatus) return currentStatus;
  if (FINAL_STATUSES.has(currentStatus)) return currentStatus;
  if ((STATUS_RANK.get(incomingStatus) || 0) < (STATUS_RANK.get(currentStatus) || 0)) {
    return currentStatus;
  }
  return incomingStatus;
};

// Shared by claims, results, recovery and callbacks in the fallback store.
const deliveryLocks = new WeakMap();
export const withSmsDeliveryLock = (store, key, task) => {
  let locks = deliveryLocks.get(store);
  if (!locks) { locks = new Map(); deliveryLocks.set(store, locks); }
  const previous = locks.get(key) || Promise.resolve();
  const current = previous.then(task, task);
  const tail = current.then(() => undefined, () => undefined);
  locks.set(key, tail);
  tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
  return current;
};

export const hasConfirmedSmsEvidence = (attempt) => Boolean(attempt && (
  attempt.providerMessageId || attempt.outcome === "confirmed" ||
  ["accepted", "sent", "delivered", "undelivered"].includes(attempt.status)
));

/** All delivery writers read inside this boundary. Twilio is outside it. */
export const createSmsDeliveryReconciler = ({
  COLLECTIONS = {
    smsDeliveryAttempts: "smsDeliveryAttempts", notificationIntents: "notificationIntents",
    notificationBatches: "notificationBatches", teamSchedules: "teamSchedules",
    notificationDeliveryFences: "notificationDeliveryFences",
  },
  getDoc, setDoc, requireFirestore = () => null, nowIso,
  onAccepted = async () => undefined,
  hashValue = (value) => createHash("sha256").update(String(value)).digest("hex"),
}) => async ({ attemptId, churchId, intentId, expectedIntent, update = {}, recovery = false, isStaleSending, callbackToken, callbackPhone, callbackAccount, requireProviderMessageId = false }) => {
  const db = requireFirestore();
  const apply = async (read, write, transaction = null) => {
    const attempt = attemptId ? await read(COLLECTIONS.smsDeliveryAttempts, attemptId) : null;
    const relatedId = intentId || attempt?.notificationIntentId;
    const intent = relatedId ? await read(COLLECTIONS.notificationIntents, relatedId) : null;
    const isAvailabilitySms = intent?.sourceType === "team_intake_recipient" &&
      ["availability_request", "availability_reminder"].includes(intent.intentType) &&
      intent.formId && intent.recipientId;
    const availabilityFenceId = isAvailabilitySms
      ? hashValue(`${intent.churchId}|availability-sms-fence|${intent.formId}|${intent.recipientId}|${intent.intentType}`)
      : "";
    const availabilityFence = availabilityFenceId
      ? await read(COLLECTIONS.notificationDeliveryFences, availabilityFenceId) : null;
    let replacementClaim = null;
    let replacementSchedule = null;
    let replacementClaimId = "";
    if (intent?.intentType === "replacement_request") {
      replacementClaimId = intent.vacancyClaimId || replacementVacancyClaimId({
        churchId: intent.churchId, scheduleId: intent.sourceId,
        occurrenceId: intent.occurrenceId, cellKey: intent.cellKey, hashValue,
      });
      [replacementClaim, replacementSchedule] = await Promise.all([
        read(COLLECTIONS.notificationBatches, replacementClaimId),
        read(COLLECTIONS.teamSchedules, intent.sourceId),
      ]);
    }
    const ignored = { ignored: true, updated: false, intent, attempt };
    // A matching intent pointer lets recovery fence a missing attempt as unknown.
    const recoveryOwnsMissingAttempt = (recovery || update.outcome === "not_sent") && attemptId && !attempt &&
      intent?.attemptId === attemptId && intent?.status === "sending";
    if (attemptId && ((!attempt && !recoveryOwnsMissingAttempt) ||
        (attempt?.attemptId && attempt.attemptId !== attemptId))) return ignored;
    if (churchId && attempt && attempt.churchId !== churchId) return ignored;
    if (attemptId && intentId && attempt && attempt.notificationIntentId !== intentId) return ignored;
    if (callbackToken !== undefined && (!attempt?.callbackToken || attempt.callbackToken !== callbackToken)) return ignored;
    if (callbackPhone && callbackPhone !== attempt?.phoneNumberSnapshot) return ignored;
    if (callbackAccount && attempt?.providerAccountId && callbackAccount !== attempt.providerAccountId) return ignored;
    if (requireProviderMessageId && attempt?.providerMessageId !== update.providerMessageId) return ignored;
    if (update.providerMessageId && attempt?.providerMessageId && update.providerMessageId !== attempt.providerMessageId) return ignored;
    if (intent && attempt && (intent.churchId !== attempt.churchId ||
        intent.memberId !== attempt.memberId || (intent.recipientId || intent.memberId) !== attempt.recipientId ||
        intent.sourceId !== attempt.sourceId)) return ignored;
    if (intent?.attemptId === attemptId && attempt &&
        ["batchId", "formId", "occurrenceId", "cellKey", "intentType"].some((key) =>
          attempt[key] !== undefined && String(attempt[key] || "") !== String(intent[key] || ""))) return ignored;
    if (intent?.attemptId === attemptId && intent?.providerMessageId && update.providerMessageId && intent.providerMessageId !== update.providerMessageId) return ignored;
    let neverStarted = false;
    if (recovery) {
      if (!intent || intent.churchId !== churchId || intent.attemptId !== expectedIntent.attemptId ||
          ["sourceId", "memberId", "recipientId", "batchId", "sendStartedAt", "approvedByUid"].some((key) => intent[key] !== expectedIntent[key])) return ignored;
      if (!hasConfirmedSmsEvidence(attempt) && !intent.providerMessageId && intent.status !== "sent" && (intent.status !== "sending" || !isStaleSending(intent))) return ignored;
    }
    const now = nowIso();
    const isScheduleAssignmentSms = intent?.channel === "sms" && intent?.sourceType === "team_schedule" &&
      (intent.intentType === "schedule_initial_notification" || intent.intentType === "schedule_change" ||
        (intent.automaticAuthorization?.kind === "automatic_scheduling" &&
          ["assignment_confirmation_follow_up", "upcoming_service_reminder"].includes(intent.intentType)));
    const reservationScope = attempt?.assignmentCoverage?.length ? attempt.assignmentCoverage
      : intent?.assignmentCoverage?.length ? intent.assignmentCoverage : intent?.scheduleChangeAssignments || [];
    const reservationOwnerOperationId = String(intent?.scheduleChangeOperationId || intent?.operationId ||
      intent?.automaticAuthorization?.actionId || intent?.batchId || intent?.intentId || "");
    const reservationRows = isScheduleAssignmentSms && reservationScope.length && reservationOwnerOperationId
      ? scheduleAssignmentReservationRows({ churchId: intent.churchId, scheduleId: intent.sourceId,
        memberId: intent.memberId, slots: reservationScope, hashValue, collections: COLLECTIONS, db }) : [];
    const intentEvidence = intent?.attemptId === attemptId && Boolean(intent.providerMessageId || (intent.status === "sent" && (!intent.providerAcceptedAttemptId || intent.providerAcceptedAttemptId === attemptId)));
    // Absence or a legacy marker is ambiguous; only persisted false proves no provider call began.
    neverStarted = Boolean(attempt && attemptId && intent?.attemptId === attemptId &&
      (recovery || update.outcome === "not_sent") && !hasConfirmedSmsEvidence(attempt) &&
      !intentEvidence && !intent?.providerMessageId && attempt.providerCallStarted === false);
    const notSentWithoutDurableStartEvidence = update.outcome === "not_sent" &&
      attempt?.providerCallStarted !== false;
    const effectiveUpdate = neverStarted ? {
      status: "failed", outcome: "not_sent",
      failureCode: "dispatch_interrupted_before_provider",
      failureMessage: "The message was not sent because sending stopped before contacting the provider.",
      ...(update.scheduleChangeOutcome ? { scheduleChangeOutcome: update.scheduleChangeOutcome } : {}),
      ...(update.retryableFailure === true ? { retryableFailure: true } : {}),
      ...(update.reviewRequired === true ? { reviewRequired: true } : {}),
      ...(update.automaticRetryAt ? { automaticRetryAt: update.automaticRetryAt } : {}),
    } : notSentWithoutDurableStartEvidence ? {
      status: "pending", outcome: "unknown",
      failureCode: "provider_start_unconfirmed",
      failureMessage: "Delivery status could not be confirmed because durable evidence that sending had not started is unavailable.",
    } : update;
    let nextAttempt = attempt;
    let attemptPatchToWrite = null;
    let intentPatchToWrite = null;
    if (attempt) {
      const confirmed = hasConfirmedSmsEvidence(attempt) || intentEvidence || Boolean(effectiveUpdate.providerMessageId) || effectiveUpdate.outcome === "confirmed";
      // Definitive rejection also survives a later generic interrupted handler.
      const definitive = ["failed", "not_sent"].includes(attempt.outcome);
      const patch = confirmed ? {
        ...((effectiveUpdate.providerMessageId || (intentEvidence && intent.providerMessageId)) ? { providerMessageId: effectiveUpdate.providerMessageId || intent.providerMessageId } : {}),
        outcome: "confirmed", status: nextSmsDeliveryStatus(
          hasConfirmedSmsEvidence(attempt) ? attempt.status : "pending",
          (effectiveUpdate.outcome === "confirmed" || effectiveUpdate.providerMessageId) ? effectiveUpdate.status || "accepted" : attempt.status || "accepted"),
        acceptedAt: attempt.acceptedAt || (intentEvidence && intent.sentAt) || now,
        ...(intent?.intentType === "schedule_initial_notification" && Array.isArray(attempt.assignmentCoverage)
          ? { assignmentCoverage: attempt.assignmentCoverage } : {}),
      } : definitive ? {} : effectiveUpdate;
      if (confirmed && (effectiveUpdate.outcome === "confirmed" || effectiveUpdate.providerMessageId) && effectiveUpdate.status === patch.status) {
        for (const key of ["failureCode", "failureMessage"]) if (effectiveUpdate[key]) patch[key] = effectiveUpdate[key];
        if (["sent", "delivered", "undelivered", "failed"].includes(patch.status)) {
          const timestamp = `${patch.status}At`;
          patch[timestamp] = attempt[timestamp] || now;
        }
      }
      const changed = Object.entries(patch).some(([key, value]) => attempt[key] !== value);
      nextAttempt = changed ? { ...attempt, ...patch, updatedAt: now } : attempt;
      // In memory this checkpoint precedes intent adoption so a failed second
      // write remains repairable. Firestore commits both documents atomically.
      if (changed) attemptPatchToWrite = { ...patch, updatedAt: now };
    }
    let nextIntent = intent;
    if (intent && (!attempt || intent.attemptId === attemptId)) {
      const confirmed = hasConfirmedSmsEvidence(nextAttempt) || intent.status === "sent" || intent.providerMessageId || intent.providerAcceptedAttemptId;
      const outcome = nextAttempt?.outcome || effectiveUpdate.outcome;
      const patch = confirmed ? {
        status: "sent", outcome: "confirmed",
        ...(hasConfirmedSmsEvidence(nextAttempt) ? { providerAcceptedAttemptId: intent.providerAcceptedAttemptId || attemptId } : {}),
        ...(nextAttempt?.providerMessageId ? { providerMessageId: nextAttempt.providerMessageId } : {}),
        sentAt: intent.sentAt || nextAttempt?.acceptedAt || now,
        providerAcceptedAt: intent.providerAcceptedAt || nextAttempt?.acceptedAt || now,
        ...(intent.intentType === "schedule_initial_notification" && Array.isArray(nextAttempt?.assignmentCoverage)
          ? { assignmentCoverage: nextAttempt.assignmentCoverage } : {}),
      } : ["failed", "not_sent"].includes(outcome) ? {
        status: ["permission_denied", "confirmed_ineligible", "already_addressed"].includes(effectiveUpdate.scheduleChangeOutcome)
          ? "suppressed" : effectiveUpdate.reviewRequired === true ? "review_required"
          : effectiveUpdate.retryableFailure === true ? "retryable_failure"
            : neverStarted ? "preview" : "failed",
        outcome,
        ...(effectiveUpdate.scheduleChangeOutcome ? { scheduleChangeOutcome: effectiveUpdate.scheduleChangeOutcome } : {}),
        ...(neverStarted ? { providerDispatchClaimToken: null, providerDispatchClaimedAt: null,
          claimToken: null, sendLeaseExpiresAt: null } : {}),
        ...(effectiveUpdate.retryableFailure === true ? { automaticRetryAt: effectiveUpdate.automaticRetryAt || null } : {}),
        ...(!neverStarted ? { approvalSnapshot: null } : {}),
      } : { status: "unknown", outcome: "unknown" };
      if (intent.intentType === "replacement_request") {
        const resolvedReplacementStates = new Set(["accepted", "declined", "expired", "canceled", "obsolete"]);
        const effectiveExpiry = Date.parse(intent.expiresAt || "");
        const occurrence = (replacementSchedule?.occurrences || []).find((row) => row?.occurrenceId === intent.occurrenceId);
        const serviceStartsAt = Date.parse(occurrence?.startsAt || "");
        const acceptedAt = Date.parse(now);
        const invitationExpired = (Number.isFinite(effectiveExpiry) && effectiveExpiry <= acceptedAt) ||
          (Number.isFinite(serviceStartsAt) && serviceStartsAt <= acceptedAt);
        if (confirmed && invitationExpired && !resolvedReplacementStates.has(intent.replacementState)) {
          patch.replacementState = "expired";
          patch.replacementStateReason = "sms_provider_receipt_after_expiry";
          patch.replacementResolvedAt = intent.replacementResolvedAt || now;
        } else if (confirmed && !resolvedReplacementStates.has(intent.replacementState)) {
          patch.replacementState = "awaiting_response";
          patch.replacementStateReason = "sms_provider_accepted";
        } else if (!confirmed && outcome === "unknown" && !resolvedReplacementStates.has(intent.replacementState)) {
          patch.replacementState = "delivery_review_required";
          patch.replacementStateReason = "sms_provider_outcome_uncertain";
        }
      }
      if (Object.entries(patch).some(([key, value]) => intent[key] !== value)) {
        nextIntent = { ...intent, ...patch, updatedAt: now };
        intentPatchToWrite = { ...patch, updatedAt: now };
      }
      if (intent.intentType === "replacement_request" && nextIntent.replacementState === "expired" &&
          replacementClaim?.intentId === relatedId) {
        await write(COLLECTIONS.notificationBatches, replacementClaimId, {
          status: "released", releasedAt: replacementClaim.releasedAt || now,
        });
      }
    }
    // A late callback belongs to its original attempt. Keep the newer attempt
    // pointer/status intact, but permanently fence further sends of this intent.
    if (intent && attempt && intent.attemptId !== attemptId && hasConfirmedSmsEvidence(nextAttempt) && !intent.providerAcceptedAttemptId) {
      nextIntent = { ...intent, providerAcceptedAttemptId: attemptId, updatedAt: now };
      await write(COLLECTIONS.notificationIntents, relatedId, { providerAcceptedAttemptId: attemptId, updatedAt: now });
    }
    const initialScheduleSms = nextIntent?.intentType === "schedule_initial_notification" && nextIntent?.channel === "sms";
    const scheduleChangeSms = nextIntent?.intentType === "schedule_change" && nextIntent?.channel === "sms";
    const assignmentAutomationSms = nextIntent?.channel === "sms" &&
      nextIntent?.automaticAuthorization?.kind === "automatic_scheduling" &&
      ["assignment_confirmation_follow_up", "upcoming_service_reminder"].includes(nextIntent.intentType);
    if ((initialScheduleSms || scheduleChangeSms || assignmentAutomationSms) && nextIntent?.churchId &&
        nextAttempt?.assignmentCoverage?.length && hasConfirmedSmsEvidence(nextAttempt) && nextAttempt.providerMessageId) {
      const acceptanceIntent = { ...nextIntent, status: "sent",
        intentType: nextAttempt.intentType || nextIntent.intentType,
        sourceId: nextAttempt.sourceId || nextIntent.sourceId,
        memberId: nextAttempt.memberId || nextIntent.memberId,
        coverageEvent: nextAttempt.coverageEvent || nextIntent.coverageEvent,
        assignmentCoverage: nextAttempt.assignmentCoverage,
        automaticAuthorization: nextIntent.automaticAuthorization ? {
          ...nextIntent.automaticAuthorization,
          purpose: nextAttempt.purpose || nextIntent.automaticAuthorization.purpose,
          coverageEvent: nextAttempt.coverageEvent || nextIntent.automaticAuthorization.coverageEvent,
          assignmentCoverage: nextAttempt.assignmentCoverage,
        } : nextIntent.automaticAuthorization,
        providerAcceptedAt: nextIntent.providerAcceptedAt || nextAttempt.acceptedAt || now,
        providerMessageId: nextAttempt.providerMessageId };
      await onAccepted({ intent: acceptanceIntent,
      attempt: nextAttempt, acceptedAt: nextAttempt.acceptedAt || nextIntent.providerAcceptedAt || nextIntent.sentAt || now,
      read, write, transaction });
    }
    let reservationSettlement = null;
    if (reservationRows.length) {
      const reservationState = nextIntent?.scheduleChangeOutcome === "already_addressed" ? "accepted"
        : nextIntent?.status === "sent" ? "accepted"
          : nextIntent?.status === "unknown" || nextIntent?.status === "sending" ? "unknown"
            : nextIntent?.status === "review_required"
              ? attempt?.providerCallStarted === false ? "released" : "review_required"
              : nextIntent?.status === "retryable_failure" ? "retryable_failure"
                : nextIntent?.status === "suppressed" ? "suppressed"
                  : nextIntent?.status === "failed" ? "failed"
                    : nextIntent?.status === "preview" ? "released" : "sending";
      reservationSettlement = { rows: reservationRows, ownerOperationId: reservationOwnerOperationId,
        intentId: reservationOwnerOperationId, state: reservationState, timestamp: now };
    }
    if (attemptPatchToWrite) await write(COLLECTIONS.smsDeliveryAttempts, attemptId, attemptPatchToWrite);
    if (intentPatchToWrite) await write(COLLECTIONS.notificationIntents, relatedId, intentPatchToWrite);
    if (isAvailabilitySms && nextIntent && attempt) {
      const accepted = Boolean(nextIntent.providerAcceptedAttemptId || nextIntent.status === "sent" ||
        hasConfirmedSmsEvidence(nextAttempt));
      const uncertain = nextIntent.status === "unknown" || nextIntent.status === "sending" || nextAttempt?.outcome === "unknown";
      const status = accepted ? "accepted" : uncertain ? "unknown" : "failed";
      const fenceAttemptId = nextIntent.providerAcceptedAttemptId || attemptId;
      const preservesPriorAcceptance = availabilityFence?.status === "accepted" &&
        availabilityFence.intentId !== relatedId && status !== "accepted";
      if (!preservesPriorAcceptance && (!availabilityFence || availabilityFence.intentId !== relatedId ||
          availabilityFence.attemptId !== fenceAttemptId || availabilityFence.status !== status)) {
        await write(COLLECTIONS.notificationDeliveryFences, availabilityFenceId, {
          churchId: intent.churchId, formId: intent.formId, recipientId: intent.recipientId,
          intentType: intent.intentType, intentId: relatedId, attemptId: fenceAttemptId,
          status, providerMessageId: nextAttempt?.providerMessageId || nextIntent.providerMessageId || "",
          updatedAt: now,
        });
      }
    }
    return { updated: nextIntent !== intent || nextAttempt !== attempt, intent: nextIntent, attempt: nextAttempt,
      ...(reservationSettlement ? { reservationSettlement } : {}) };
  };
  if (db) {
    const result = await db.runTransaction(async (transaction) => apply(
      async (collection, id) => {
        const snapshot = await transaction.get(db.collection(collection).doc(id));
        return snapshot.exists ? snapshot.data() : null;
      },
      (collection, id, patch) => transaction.set(db.collection(collection).doc(id), patch, { merge: true }),
      transaction,
    ));
    if (result.reservationSettlement) await updateScheduleAssignmentReservationState({ db, ...result.reservationSettlement });
    const { reservationSettlement, ...publicResult } = result;
    return publicResult;
  }
  // SID lookup is attribution only; actual state is reread under the intent lock.
  const discovered = !intentId && attemptId ? await getDoc(COLLECTIONS.smsDeliveryAttempts, attemptId) : null;
  return withSmsDeliveryLock(getDoc, `${churchId || discovered?.churchId}|${intentId || discovered?.notificationIntentId || attemptId}`, () => apply(
    getDoc, (collection, id, patch) => setDoc(collection, id, patch, { merge: true }),
  ));
};
