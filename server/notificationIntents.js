import { createHmac, randomBytes } from "node:crypto";
import { redactVolunteerSecrets } from "./volunteerPrivacy.js";
import {
  approveReviewedScheduleBatch,
  claimReviewedNotificationBatch,
  createScheduleBatchStoreOperations,
  createScheduleBatchDispatcher,
  executeReviewedNotificationBatch,
  notificationBatchReviewVersion,
  ownsScheduleBatchLease,
} from "./notificationBatches.js";
import { resolveScheduleSmsDispatchConfig } from "./scheduleSmsDispatchConfig.js";
import { createScheduleSmsProviderGovernor, createScheduleSmsRunBudget } from "./scheduleSmsDispatchBudget.js";
import { isChurchMessagingReady, normalizeChurchMessagingConfig } from "./churchMessagingConfig.js";
import { resolveSmsMemberEligibility } from "./smsEligibility.js";
import { smsConsentIdForChurchPhone } from "./smsConsent.js";
import { createSmsDeliveryReconciler, withSmsDeliveryLock, hasConfirmedSmsEvidence, normalizeSmsDeliveryStatus } from "./smsDeliveryAttempts.js";
import { deliveryKey as notificationDeliveryKey } from "./notificationLedger.js";
import { buildTeamIntakeSms, measureSmsMessage } from "./smsMessage.js";
import { createReplacementInvitationResponseUrl } from "./replacementInvitationToken.js";
import {
  buildScheduleInitialSmsMessage,
  getScheduleMemberAssignments,
  mapWithConcurrency,
  scheduleInitialSmsIdempotencyKey,
} from "./scheduleInitialSms.js";
import { publishedScheduleNotificationChannelIncludes, resolveAssignmentNotificationChannel, resolveAvailabilityNotificationChannel, resolvePublishedScheduleNotificationChannel,
  resolvePublishedScheduleNotificationAuthorization, schedulingActionIdFor, schedulingSettingsIdFor } from "./schedulingCycles.js";
import { publishedScheduleAssignmentSnapshotHash } from "./schedulingPublishedScheduleNotification.js";
import { readAssignmentCellHolderId, readAssignmentResponse } from "./scheduleResponses.js";
import { resolveOccurrenceIdentity } from "../shared/teamScheduleOccurrences.ts";
import { acceptedScheduleAssignmentCoveragePatch, isScheduleAssignmentCoverageAccepted, scheduleAssignmentCoverageRows,
  scheduleAssignmentReservationRows, isAuthorizedInitialPublicationChannelHandoff } from "./scheduleAssignmentEmailDelivery.js";
import { scheduleChangeDurableDocumentFitsLimit } from "./scheduleChangeCommunicationReview.js";
import { createScheduleCommunicationContentSnapshot, scheduleCommunicationContentForCoverage } from "./scheduleCommunicatedState.js";
import { buildAcceptedAssignmentConfirmationFollowUpWork } from "./schedulingAssignmentConfirmationFollowUp.js";
import { evaluateUpcomingServiceReminderSpacing } from "./schedulingUpcomingServiceReminderPolicy.js";
import {
  replacementInvitationIntentId,
  replacementInvitationExpiry,
  replacementVacancyClaimId,
  replacementVacancyGeneration,
} from "./replacementInvitationIdentity.js";
import { hasPersonalizedIntakeResponseFields, intakeFormCollectsServiceAvailability } from "./teamIntakeFields.js";

export const NOTIFICATION_INTENT_TYPES = Object.freeze([
  "availability_request",
  "availability_reminder",
  "assignment_notification",
  "assignment_confirmation",
  "schedule_change",
  "replacement_request",
  "schedule_initial_notification",
  "schedule_assignment_email_notification",
  "assignment_confirmation_follow_up",
  "upcoming_service_reminder",
  "custom_message",
]);

export const NOTIFICATION_INTENT_STATUSES = Object.freeze([
  "preview",
  "ready",
  "sending",
  "sent",
  "failed",
  "unknown",
  "suppressed",
  "retryable_failure",
  "review_required",
]);
export const NOTIFICATION_SEND_STALE_AFTER_MS = 2 * 60 * 1000;
export const NOTIFICATION_PREVIEW_TTL_MS = 10 * 60 * 1000;
const AUTOMATIC_SCHEDULE_SMS_MAX_ATTEMPTS = 3;
const AUTOMATIC_SCHEDULE_SMS_RETRY_WINDOW_MS = 6 * 60 * 60 * 1000;
// The explicit environment switch stays off by default. Segment pacing is
// mandatory so a future activation cannot inherit an unverified send rate.
export const SCHEDULE_BULK_DISPATCH_READY = resolveScheduleSmsDispatchConfig().enabled;
// Other automatic notification purposes remain disabled by default. Published
// schedule SMS has its own church authorization and server environment gate.
export const AUTOMATIC_NOTIFICATION_SENDS_DISABLED = true;
export const AUTOMATIC_SMS_DELIVERY_ENABLED = process.env.SCHEDULING_AUTOMATION_SMS_ENABLED === "true";

const normalize = (value) => String(value ?? "").trim();
const SMS_MESSAGING_UNAVAILABLE_ERROR = "SMS messaging must be enabled and fully configured for this church. Update the church SMS settings, then review the message again.";
const SCHEDULE_SMS_NOT_READY_ERROR = "Bulk schedule SMS is not ready for dispatch.";
const SCHEDULE_SMS_DISABLED_ERROR = "Bulk schedule SMS is disabled until safe background dispatch and restart recovery are ready.";
const normalizeAvailabilityAudience = (audienceType, intentType = "") => {
  if (["not_contacted", "first"].includes(normalize(audienceType))) return "not_contacted";
  if (["nonresponders", "reminder"].includes(normalize(audienceType))) return "nonresponders";
  if (normalize(audienceType) === "specific") return "specific";
  return intentType === "availability_reminder" ? "nonresponders" : "not_contacted";
};
const safeErrorMessage = (error, fallback) => {
  const value = normalize(error?.message);
  if (!value || /https?:\/\/|(?:^|\/)\/?(?:a|schedule-response|teams\/intake)\//i.test(value)) return fallback;
  return value.slice(0, 300);
};
const safeClientErrorMessage = (error, fallback, knownServiceErrors = []) =>
  (Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 500) ||
  (error?.statusCode === 503 && [SMS_MESSAGING_UNAVAILABLE_ERROR, ...knownServiceErrors].includes(error.message))
    ? safeErrorMessage(error, fallback)
    : fallback;
const safeProviderFailureMessage = (error, fallback) => {
  const value = normalize(error?.message || error?.details?.message || error?.response?.data?.message);
  if (!value) return fallback;
  return value
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[URL]")
    .slice(0, 500);
};
const safeIntentSendFailureMessage = (error, fallback, knownServiceErrors = []) =>
  (Number.isInteger(error?.statusCode) && error.statusCode >= 400 && error.statusCode < 500) ||
  (error?.statusCode === 503 && [
    SMS_MESSAGING_UNAVAILABLE_ERROR,
    SCHEDULE_SMS_NOT_READY_ERROR,
    SCHEDULE_SMS_DISABLED_ERROR,
    ...knownServiceErrors,
  ].includes(error.message))
    ? safeErrorMessage(error, fallback)
    : fallback;
const publicAttempt = ({ callbackToken: _callbackToken, ...attempt }) => attempt;
const keyedFingerprintFor = (value) => createHmac("sha256", process.env.AUTH_SESSION_SECRET || "dev-auth-secret")
  .update(JSON.stringify(value)).digest("hex");
const destinationFingerprintFor = (phoneNumber) => keyedFingerprintFor({ phoneNumber: String(phoneNumber || "") });
const automaticScheduleSmsPayloadFingerprintFor = ({ churchId, teamId, scheduleId, memberId, message,
  sourceFingerprint, destinationFingerprint, assignmentSnapshotHash }) => keyedFingerprintFor({
  churchId, teamId, scheduleId, memberId, message, sourceFingerprint,
  destinationFingerprint, assignmentSnapshotHash,
});
const automaticAssignmentSmsPayloadFingerprintFor = ({ churchId, teamId, scheduleId, memberId,
  purpose, message, destinationFingerprint, assignmentCoverage, responseUrl, sourceFingerprint }) => keyedFingerprintFor({
  churchId, teamId, scheduleId, memberId, purpose, message, destinationFingerprint,
  assignmentCoverage, responseUrl, sourceFingerprint,
});

const initialScheduleSmsCoverageSnapshot = ({ churchId, scheduleId, schedule, memberId, timeZone, hashValue, now = Date.now() }) => {
  const slots = [];
  const occurrenceById = new Map((schedule?.occurrences || []).map((occurrence) => [occurrence?.occurrenceId, occurrence]));
  for (const [occurrenceId, cells] of Object.entries(schedule?.assignments || {})) {
    const occurrence = occurrenceById.get(occurrenceId);
    const identity = resolveOccurrenceIdentity(occurrence, timeZone);
    const startsAt = Date.parse(occurrence?.startsAt || "");
    if (!identity || !Number.isFinite(startsAt) || startsAt <= now) continue;
    for (const [cellKey, cell] of Object.entries(cells || {})) {
      if (readAssignmentCellHolderId(cell) !== memberId) continue;
      const positionId = String(cellKey || "").split("::")[0];
      if (!positionId) continue;
      const assignmentCreatedAt = String(schedule?.primaryAssignmentCreatedAt?.[occurrenceId]?.[cellKey] || "");
      const assignmentGeneration = assignmentCreatedAt
        ? hashValue(JSON.stringify([memberId, assignmentCreatedAt])) : "";
      slots.push({ occurrenceId, logicalOccurrenceId: identity.logicalOccurrenceId, cellKey, positionId,
        ...(assignmentCreatedAt ? { assignmentCreatedAt, assignmentGeneration } : {}) });
    }
  }
  if (slots.length > 400) throw Object.assign(new Error("This schedule has more than 400 upcoming assignment slots; review the SMS assignment coverage."), { statusCode: 409 });
  const rows = scheduleAssignmentCoverageRows({ churchId, scheduleId: scheduleId || schedule?.scheduleId, memberId,
    recipientEmail: memberId, coverageRecipient: memberId, slots, hashValue, collections: { notificationDeliveries: "notificationDeliveries" },
    db: { collection: () => ({ doc: () => ({}) }) } });
  return rows.map((row, index) => ({ id: row.id, deliveryKey: row.deliveryKey,
    occurrenceId: slots[index].occurrenceId, logicalOccurrenceId: slots[index].logicalOccurrenceId,
    cellKey: slots[index].cellKey, positionId: slots[index].positionId,
    ...(slots[index].assignmentCreatedAt ? { assignmentCreatedAt: slots[index].assignmentCreatedAt,
      assignmentGeneration: slots[index].assignmentGeneration } : {}) }))
    .sort((left, right) => left.logicalOccurrenceId.localeCompare(right.logicalOccurrenceId) ||
      left.occurrenceId.localeCompare(right.occurrenceId) || left.cellKey.localeCompare(right.cellKey));
};
const automaticAvailabilitySmsPayloadFingerprintFor = ({ churchId, teamId, cycleId, formId, recipientId,
  purpose, memberId, message, sourceFingerprint, destinationFingerprint }) => keyedFingerprintFor({
  churchId, teamId, cycleId, formId, recipientId, purpose, memberId, message, sourceFingerprint, destinationFingerprint,
});
const approvalBindingFingerprintFor = (intent, validated, authorizationFingerprint, authorizedByUid = "") => keyedFingerprintFor({
  churchId: intent.churchId,
  sourceType: intent.sourceType,
  authorizedByUid,
  memberId: intent.memberId,
  recipientId: intent.recipientId || "",
  intentType: intent.intentType,
  // A custom message's source fingerprint contains its per-send batch ID.
  // The stable fields below bind the recipient review across fresh batches.
  sourceFingerprint: intent.sourceType === "custom_message" ? "" : validated.sourceFingerprint,
  authorizationFingerprint,
  phoneNumber: validated.phoneNumber || "",
  eligibilityStatus: validated.eligibilityStatus || "",
  consent: {
    status: validated.consent?.status || "",
    verifiedAt: validated.consent?.verifiedAt || "",
    consentedAt: validated.consent?.consentedAt || "",
    optedOutAt: validated.consent?.optedOutAt || "",
  },
  message: validated.message,
  segmentCount: measureSmsMessage(validated.message).segmentCount,
});
const intentIdFor = (hashValue, churchId, idempotencyKey) =>
  hashValue(`${churchId}|notification-intent|${idempotencyKey}`);
const availabilityDeliveryFenceIdFor = ({ hashValue, churchId, formId, recipientId, intentType }) =>
  hashValue(`${churchId}|availability-sms-fence|${formId}|${recipientId}|${intentType}`);
const RESOLVED_REPLACEMENT_STATES = new Set(["accepted", "declined", "expired", "canceled", "obsolete"]);
const scheduleInitialBatchIdFor = (hashValue, churchId, scheduleId) =>
  hashValue(`${churchId}|notification-batch|schedule_initial_sms|${scheduleId}|initial`);

export const createNotificationIntent = ({
  churchId,
  intentType,
  sourceType,
  sourceId,
  sourceVersion = "",
  memberId,
  formId = "",
  recipientId = "",
  batchId = "",
  reminderRound = 0,
  audienceType = "",
  originalMemberId = "",
  occurrenceId = "",
  cellKey = "",
  idempotencyKey,
  message,
  now,
}) => {
  const normalizedChurchId = normalize(churchId);
  const normalizedType = normalize(intentType);
  const normalizedMemberId = normalize(memberId);
  if (
    !normalizedChurchId ||
    !NOTIFICATION_INTENT_TYPES.includes(normalizedType) ||
    !normalize(sourceType) ||
    !normalize(sourceId) ||
    !normalizedMemberId ||
    !normalize(idempotencyKey) ||
    !normalize(message)
  ) {
    throw new Error("A valid church, source, member, event, and message are required.");
  }
  return {
    churchId: normalizedChurchId,
    intentType: normalizedType,
    sourceType: normalize(sourceType),
    sourceId: normalize(sourceId),
    sourceVersion: normalize(sourceVersion),
    memberId: normalizedMemberId,
    ...(normalize(formId) ? { formId: normalize(formId) } : {}),
    ...(normalize(recipientId) ? { recipientId: normalize(recipientId) } : {}),
    ...(normalize(batchId) ? { batchId: normalize(batchId) } : {}),
    ...(reminderRound ? { reminderRound: Number(reminderRound) } : {}),
    ...(normalize(audienceType) ? { audienceType: normalize(audienceType) } : {}),
    ...(normalize(originalMemberId) ? { originalMemberId: normalize(originalMemberId) } : {}),
    occurrenceId: normalize(occurrenceId),
    cellKey: normalize(cellKey),
    idempotencyKey: normalize(idempotencyKey),
    channel: "sms",
    message: normalize(message),
    status: "preview",
    createdAt: now,
    updatedAt: now,
  };
};

export const createNotificationIntentHandlers = ({
  COLLECTIONS,
  assertCsrf,
  createId,
  deleteDoc = async () => undefined,
  getDoc,
  hashValue,
  httpError,
  nowIso,
  queryDocs,
  requireFirestore,
  requireTeamsEdit,
  authorizeCustomMember = async (req, churchId) => ({ admin: await requireTeamsEdit(req, churchId), scoped: false }),
  authorizeMessagingHistory = async (req, churchId) => ({ admin: await requireTeamsEdit(req, churchId), scoped: false }),
  authorizeSchedule = async (req, churchId) => ({ admin: await requireTeamsEdit(req, churchId), scoped: false }),
  authorizeScheduleActor = async () => { throw httpError(403, "Schedule management access is no longer available."); },
  authorizeAvailabilityForm = async () => {
    throw httpError(403, "Availability form access required.");
  },
  isAvailabilityRecipientInFormScope = async () => true,
  getSmsConsentForChurchPhone,
  prepareAvailabilityNotificationRecipients = async () => ({ form: null, results: [] }),
  prepareScheduleInitialSmsRecipients = async () => [],
  isUniqueSmsMemberPhone = async () => false,
  isNotificationEnabled = (category, value) => value !== false && value !== "none",
  normalizeNotificationPreferences = (value) => value || {},
  resolveAvailabilityNotificationContext = async () => null,
  getAvailabilityEmailInitialAcceptance = async () => null,
  resolveScheduleNotificationContext = async () => null,
  revalidateScheduleChangeRecipient = async () => ({ eligible: false, reason: "Reviewed schedule updates are unavailable." }),
  validateReplacementCandidate = async () => { throw httpError(501, "Replacement candidate validation is unavailable."); },
  smsProviderFactory,
  smsServerReadiness = () => ({ ready: true, problems: [] }),
  validateTwilioStatusCallbackUrl,
  setDoc,
  automaticSendsDisabled = AUTOMATIC_NOTIFICATION_SENDS_DISABLED,
  automaticSmsDeliveryEnabled = AUTOMATIC_SMS_DELIVERY_ENABLED,
  automaticEmailDeliveryEnabled = process.env.SCHEDULING_AUTOMATION_EMAIL_ENABLED === "true",
  automaticEmailProviderReady = false,
  scheduleBulkDispatchReady = SCHEDULE_BULK_DISPATCH_READY,
  scheduleSmsDispatchConfig = resolveScheduleSmsDispatchConfig(),
  logger = console,
}) => {
  const isSmsConfigurationReady = (config, { requireManualEnabled = true } = {}) => {
    const normalized = normalizeChurchMessagingConfig(config, config?.churchId);
    return Boolean(normalized && isChurchMessagingReady(normalized, { requireManualEnabled }) &&
      smsServerReadiness(normalized)?.ready === true);
  };
  const smsConfigurationReadinessMessage = (config, { requireManualEnabled = true } = {}) => {
    const normalized = normalizeChurchMessagingConfig(config, config?.churchId);
    if (!normalized || !isChurchMessagingReady(normalized, { requireManualEnabled })) return SMS_MESSAGING_UNAVAILABLE_ERROR;
    const serverProblems = smsServerReadiness(normalized)?.problems || [];
    return serverProblems.length ? serverProblems.join(" ") : SMS_MESSAGING_UNAVAILABLE_ERROR;
  };
  const saveAcceptedInitialScheduleSms = async ({ intent, attempt, acceptedAt, read, write, transaction }) => {
    const db = requireFirestore();
    const source = Array.isArray(attempt?.assignmentCoverage) ? attempt.assignmentCoverage : [];
    const initialScheduleSms = intent?.intentType === "schedule_initial_notification" && intent.channel === "sms";
    const scheduleChangeSms = intent?.intentType === "schedule_change" && intent.channel === "sms";
    const assignmentAutomation = intent?.automaticAuthorization?.kind === "automatic_scheduling" &&
      ["assignment_confirmation_follow_up", "upcoming_service_reminder"].includes(intent?.intentType);
    const expectedAutomationEvent = intent?.intentType === "assignment_confirmation_follow_up"
      ? "schedule.assignment_confirmation_follow_up.sms" : "schedule.upcoming_service_reminder.sms";
    const event = assignmentAutomation ? expectedAutomationEvent : "schedule.assigned";
    if (!db || !transaction || !source.length || source.length > 400 ||
        intent?.channel !== "sms" || (!initialScheduleSms && !scheduleChangeSms && !assignmentAutomation) ||
        intent.sourceType !== "team_schedule" ||
        (intent.automaticAuthorization?.memberId && intent.memberId !== intent.automaticAuthorization.memberId)) return;
    const memberId = String(intent.memberId || "").trim();
    const scheduleId = String(intent.sourceId || "").trim();
    const providerMessageId = String(attempt?.providerMessageId || "").trim();
    if (!memberId || !scheduleId || !intent.teamId || !intent.churchId || !providerMessageId ||
        (intent.providerMessageId && intent.attemptId === attempt.attemptId && intent.providerMessageId !== providerMessageId)) return;
    if (assignmentAutomation && (intent.automaticAuthorization.purpose !== intent.intentType ||
        intent.automaticAuthorization.coverageEvent !== event || intent.coverageEvent !== event)) return;
    const coverageRows = source.map((row) => ({ ...row,
      ref: row?.id ? db.collection(COLLECTIONS.notificationDeliveries).doc(row.id) : null,
      event, deliveryRecipient: memberId }));
    if (coverageRows.some((row) => !row.id || !row.ref || !row.occurrenceId || !row.logicalOccurrenceId ||
        !row.cellKey || !row.positionId)) return;
    const expectedRows = scheduleAssignmentCoverageRows({ churchId: intent.churchId, scheduleId, recipientEmail: memberId,
      memberId, slots: coverageRows, hashValue, collections: COLLECTIONS, db, event, coverageRecipient: memberId });
    if (coverageRows.some((row, index) => row.id !== expectedRows[index].id ||
        (row.deliveryKey && row.deliveryKey !== expectedRows[index].deliveryKey))) return;
    const currentRows = await Promise.all(coverageRows.map((row) => read(COLLECTIONS.notificationDeliveries, row.id)));
    const work = initialScheduleSms ? await buildAcceptedAssignmentConfirmationFollowUpWork({ transaction, db,
      intent: { ...intent, scheduleId, recipientId: memberId, providerMessageId,
        providerAcceptedAt: acceptedAt }, coverageRows, recipientId: memberId,
      acceptedAt, providerMessageId, collections: COLLECTIONS, hashValue }) : null;
    const existing = work?.ref ? await transaction.get(work.ref) : null;
    for (let index = 0; index < coverageRows.length; index += 1) {
      const row = coverageRows[index];
      const current = currentRows[index];
      if (current && (current.churchId !== intent.churchId || current.subject !== scheduleId ||
          current.event !== event || (current.recipientId || current.memberId) &&
            (current.recipientId || current.memberId) !== memberId ||
          current.assignmentGeneration && current.assignmentGeneration !== row.assignmentGeneration)) continue;
      const savedContent = scheduleCommunicationContentForCoverage(
        attempt?.communicationContentSnapshot || intent?.communicationContentSnapshot, row);
      const communicationContent = savedContent
        ? { ...savedContent, deliveryConfirmed: attempt?.status === "delivered" } : null;
      const acceptedEvidence = acceptedScheduleAssignmentCoveragePatch({ current: current || {}, recipientId: memberId,
        channel: "sms", purpose: assignmentAutomation ? intent.intentType : scheduleChangeSms
          ? (communicationContent?.purpose || row.purpose || "schedule_change") : "schedule_initial_notification",
        event, intentId: intent.intentId, attemptId: attempt.attemptId, providerMessageId, acceptedAt,
        communicationContent });
      await write(COLLECTIONS.notificationDeliveries, row.id, {
        churchId: intent.churchId, teamId: intent.teamId, deliveryKey: row.deliveryKey,
        recipientId: memberId, memberId, event, subject: scheduleId,
        occurrence: `${row.occurrenceId}#${row.cellKey}`, occurrenceId: row.occurrenceId,
        logicalOccurrenceId: row.logicalOccurrenceId, cellKey: row.cellKey, positionId: row.positionId,
        ...(row.assignmentGeneration ? { assignmentGeneration: row.assignmentGeneration } : {}),
        ...(row.assignmentCreatedAt ? { assignmentCreatedAt: row.assignmentCreatedAt } : {}),
        ...acceptedEvidence,
        updatedAt: acceptedAt,
      });
    }
    if (!work?.ref || !work.data) return;
    if (!existing.exists) { transaction.create(work.ref, work.data); return; }
    const current = existing.data();
    if (!["pending", "retryable_failure"].includes(current.state) || current.followUpIntentId) return;
    const byId = new Map([...(current.initialAssignmentCoverage || []), ...work.data.initialAssignmentCoverage].map((row) => [row.id, row]));
    const receipts = new Map([...(current.initialReceipts || []), ...(work.data.initialReceipts || [])].map((row) => [row.intentId, row]));
    transaction.set(work.ref, { initialAssignmentCoverage: [...byId.values()].slice(0, 400),
      initialReceipts: [...receipts.values()].slice(0, 4),
      initialAcceptedChannels: [...new Set([...(current.initialAcceptedChannels || []), "sms"])],
      result: { ...current.result, assignmentCount: Math.min(400, byId.size) }, updatedAt: acceptedAt }, { merge: true });
  };
  const reconcileDelivery = createSmsDeliveryReconciler({ COLLECTIONS, getDoc, setDoc, requireFirestore, nowIso, hashValue,
    onAccepted: saveAcceptedInitialScheduleSms });
  const isScheduleBulkDispatchReady = () => Boolean(scheduleBulkDispatchReady && requireFirestore());
  const maxAutomaticSmsRecipientsPerRun = Math.min(10, Number(scheduleSmsDispatchConfig.maxRecipientsPerRun || 10));
  const scheduleSmsProviderGovernor = createScheduleSmsProviderGovernor({
    maxConcurrentProviderRequests: Math.min(2, Number(scheduleSmsDispatchConfig.maxConcurrentProviderRequests || 1)),
    segmentsPerSecond: Number(scheduleSmsDispatchConfig.segmentsPerSecond || 0),
  });
  const createAutomaticScheduleSmsRunContext = () => ({
    smsBudget: createScheduleSmsRunBudget({
      maxRecipients: maxAutomaticSmsRecipientsPerRun,
      maxSegments: maxAutomaticSmsRecipientsPerRun * 3,
    }),
    audienceReadCache: new Map(),
  });
  const automaticSmsRetryAt = (attemptCount, now = new Date()) => {
    const delay = Math.min(15 * 60 * 1000, 30_000 * (2 ** Math.max(0, Number(attemptCount || 1) - 1)));
    return new Date(now.getTime() + delay).toISOString();
  };
  const memoryClaims = new Map();
  let scheduleBatchDispatcher = null;
  const runMemoryClaim = (id, task) => {
    const previous = memoryClaims.get(id) || Promise.resolve();
    const current = previous.then(task, task);
    memoryClaims.set(id, current.then(() => undefined, () => undefined));
    return current;
  };

  const writeAvailabilityDeliveryFence = async (intent, attemptId, status, extra = {}) => {
    if (intent?.sourceType !== "team_intake_recipient" ||
        !["availability_request", "availability_reminder"].includes(intent.intentType) || !intent.formId || !intent.recipientId) return;
    const fenceId = availabilityDeliveryFenceIdFor({ hashValue, churchId: intent.churchId,
      formId: intent.formId, recipientId: intent.recipientId, intentType: intent.intentType });
    const collection = COLLECTIONS.notificationDeliveryFences || "notificationDeliveryFences";
    const patch = { churchId: intent.churchId, formId: intent.formId, recipientId: intent.recipientId,
      intentType: intent.intentType, intentId: intent.intentId, attemptId, status, ...extra, updatedAt: nowIso() };
    const db = requireFirestore();
    if (!db) return setDoc(collection, fenceId, patch, { merge: true });
    await db.runTransaction(async (transaction) => {
      const ref = db.collection(collection).doc(fenceId);
      const snapshot = await transaction.get(ref);
      const current = snapshot.exists ? snapshot.data() : null;
      if (current?.intentId !== intent.intentId || current?.attemptId !== attemptId) return;
      transaction.set(ref, patch, { merge: true });
    });
  };

  const mutateIntent = async (churchId, intentId, change) => {
    const db = requireFirestore();
    const apply = async (read, write) => {
      const current = await read(COLLECTIONS.notificationIntents, intentId);
      const attempt = current?.attemptId ? await read(COLLECTIONS.smsDeliveryAttempts, current.attemptId) : null;
      const patch = change(current, attempt);
      if (patch) await write(patch);
      return patch ? { ...current, ...patch } : current;
    };
    if (db) return db.runTransaction(async (transaction) => apply(
      async (collection, id) => {
        const snap = await transaction.get(db.collection(collection).doc(id));
        return snap.exists ? snap.data() : null;
      },
      (patch) => transaction.set(db.collection(COLLECTIONS.notificationIntents).doc(intentId), patch, { merge: true }),
    ));
    return withSmsDeliveryLock(getDoc, `${churchId}|${intentId}`, () => apply(getDoc,
      (patch) => setDoc(COLLECTIONS.notificationIntents, intentId, patch, { merge: true })));
  };

  const deleteUnusedIntent = async (churchId, intentId) => {
    const unused = (current) => current?.churchId === churchId &&
      ["preview", "ready"].includes(current.status) && !current.attemptId && !current.providerAcceptedAttemptId;
    const db = requireFirestore();
    if (db) return db.runTransaction(async (transaction) => {
      const ref = db.collection(COLLECTIONS.notificationIntents).doc(intentId);
      const snapshot = await transaction.get(ref);
      if (snapshot.exists && unused(snapshot.data())) transaction.delete(ref);
    });
    return withSmsDeliveryLock(getDoc, `${churchId}|${intentId}`, async () => {
      if (unused(await getDoc(COLLECTIONS.notificationIntents, intentId))) await deleteDoc(COLLECTIONS.notificationIntents, intentId);
    });
  };

  const listChurchDocs = (collection, churchId, filters = [], limit = 500) =>
    queryDocs(collection, [{ field: "churchId", value: churchId }, ...filters], { limit });

  const redactPersonalizedLinks = (message) => redactVolunteerSecrets(normalize(message)
    .replace(/(?:https?:\/\/[^\s]+)?\/s\/?#[^\s]+/gi, "[private response link]")
    .replace(/(?:https?:\/\/[^\s]+)?\/a\/[^\s?#]+/gi, "[private response link]")
    .replace(/(?:https?:\/\/[^\s]+)?\/(?:schedule-response|teams\/intake)\/[^\s?#]+/gi, "[private response link]"));

  const accessFingerprintFor = ({ admin, scoped, schedule } = {}) => {
    if (!scoped) return "";
    const teamScopes = admin?.permissions?.teamScopes || {};
    return hashValue(JSON.stringify({
      uid: admin?.user?.uid || "",
      role: admin?.role || "",
      teams: admin?.permissions?.teams || "none",
      teamScopes: Object.fromEntries(Object.entries(teamScopes).sort(([a], [b]) => a.localeCompare(b))),
      ...(schedule ? { scheduleId: schedule.scheduleId || schedule.id, teamId: schedule.teamId } : {}),
    }));
  };

  const authorizeForm = async (req, churchId, formId) => {
    const form = await getDoc(COLLECTIONS.teamIntakeForms, formId);
    if (!form || form.churchId !== churchId) throw httpError(404, "Availability form not found.");
    let admin;
    try {
      admin = await requireTeamsEdit(req, churchId);
      if (form.purpose !== "team_availability") return { form, admin, scoped: false };
    } catch {
      // The purpose-specific guard below decides whether a selected-Team
      // editor may manage this exact form.
    }
    const access = await authorizeAvailabilityForm(req, churchId, form);
    return { form, ...access };
  };

  const authorizeIntent = async (req, churchId, intent) => {
    if (!intent || intent.churchId !== churchId) throw httpError(404, "Message preview not found.");
    if (intent.sourceType === "custom_message" && intent.intentType === "custom_message") {
      const member = await getDoc(COLLECTIONS.teamRosterMembers, intent.memberId);
      if (!member || member.churchId !== churchId) throw httpError(404, "Message preview not found.");
      const access = await authorizeCustomMember(req, churchId, member);
      const batch = await getDoc(COLLECTIONS.notificationBatches, intent.batchId);
      if (!batch || batch.churchId !== churchId || batch.intentType !== "custom_message" ||
          (access.scoped && batch.createdByUid !== access.admin?.user?.uid)) {
        throw httpError(404, "Message preview not found.");
      }
      return access;
    }
    if (intent.sourceType === "team_schedule") {
      return authorizeScheduleSource(req, churchId, intent.sourceId, intent.cellKey);
    }
    if (intent.sourceType !== "team_intake_recipient" || !intent.formId) {
      throw httpError(404, "Message preview not found.");
    }
    const access = await authorizeForm(req, churchId, intent.formId);
    if (
      access.scoped === true &&
      access.form?.purpose === "team_availability" &&
      !(await isAvailabilityRecipientInFormScope({
        churchId,
        formId: intent.formId,
        recipientId: intent.recipientId || intent.sourceId,
        memberId: intent.memberId,
      }))
    ) {
      throw httpError(404, "Message preview not found.");
    }
    return access;
  };

  const authorizeScheduleSource = async (req, churchId, scheduleId, cellKey = "", records = null) => {
    const schedule = records ? records.schedule : await getDoc(COLLECTIONS.teamSchedules, scheduleId);
    if (!schedule || schedule.churchId !== churchId) throw httpError(404, "Schedule not found.");
    return { schedule, ...await authorizeSchedule(req, churchId, schedule, cellKey) };
  };

  const listIntentPage = async ({ churchId, filters, limit, cursor }) => {
    const db = requireFirestore();
    if (db) {
      const collection = db.collection(COLLECTIONS.notificationIntents);
      let query = collection.where("churchId", "==", churchId);
      for (const filter of filters) query = query.where(filter.field, filter.op || "==", filter.value);
      query = query.orderBy("createdAt", "desc").limit(limit + 1);
      if (cursor) {
        const cursorSnapshot = await collection.doc(cursor).get();
        if (!cursorSnapshot.exists || cursorSnapshot.data()?.churchId !== churchId) throw httpError(400, "Message history cursor is invalid.");
        if (filters.some((filter) => cursorSnapshot.data()?.[filter.field] !== filter.value)) throw httpError(400, "Message history cursor is invalid.");
        query = query.startAfter(cursorSnapshot);
      }
      const snapshot = await query.get();
      const docs = snapshot.docs;
      const hasMore = docs.length > limit;
      const pageDocs = docs.slice(0, limit);
      return {
        intents: pageDocs.map((doc) => ({ intentId: doc.id, ...doc.data() })),
        nextCursor: hasMore ? pageDocs[pageDocs.length - 1]?.id || "" : "",
      };
    }
    const all = await listChurchDocs(COLLECTIONS.notificationIntents, churchId, filters, 1000000);
    all.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")) || String(b.intentId || b.id).localeCompare(String(a.intentId || a.id)));
    const cursorIndex = cursor ? all.findIndex((item) => (item.intentId || item.id) === cursor) : -1;
    if (cursor && cursorIndex < 0) throw httpError(400, "Message history cursor is invalid.");
    const start = cursor ? cursorIndex + 1 : 0;
    const page = all.slice(start, start + limit + 1);
    const hasMore = page.length > limit;
    const intents = page.slice(0, limit);
    return { intents, nextCursor: hasMore ? intents[intents.length - 1]?.intentId || intents[intents.length - 1]?.id || "" : "" };
  };

  const loadScheduleCommunicationCoverage = async (churchId, schedule) => {
    const assignments = [];
    for (const [occurrenceId, cells] of Object.entries(schedule?.assignments || {})) {
      for (const [cellKey, cell] of Object.entries(cells || {})) {
        const memberId = readAssignmentCellHolderId(cell);
        if (memberId) assignments.push({ memberId, occurrenceId, cellKey,
          assignmentCreatedAt: String(schedule.primaryAssignmentCreatedAt?.[occurrenceId]?.[cellKey] || "") });
      }
    }
    if (assignments.length > 400) return { complete: false, reason: "too_many_assignments",
      issuesComplete: false, issuesReason: "unavailable", rows: [] };

    const records = await queryDocs(COLLECTIONS.notificationDeliveries, [
      { field: "churchId", value: churchId },
      { field: "subject", value: schedule.scheduleId },
      { field: "event", value: "schedule.assigned" },
    ], {
      limit: 1001,
      includeDocumentId: true,
      select: ["churchId", "subject", "event", "occurrence", "status", "recipientId", "memberId",
        "acceptedMembers", "acceptedChannels", "acceptedReceipts", "channel", "providerAcceptedAt", "sentAt",
        "purpose", "intentType", "assignmentGeneration", "updatedAt"],
    });
    const complete = records.length <= 1000;
    const recordsByOccurrence = new Map();
    for (const record of records) {
      if (record.event !== "schedule.assigned" || record.subject !== schedule.scheduleId) continue;
      const identity = String(record.occurrence || "").split("#").slice(0, 2).join("#");
      if (!identity) continue;
      const bucket = recordsByOccurrence.get(identity) || [];
      bucket.push(record);
      recordsByOccurrence.set(identity, bucket);
    }
    const assignmentByCell = new Map(assignments.map((assignment) => [
      `${assignment.occurrenceId}#${assignment.cellKey}`, { ...assignment, communicationIssues: [] },
    ]));
    const actionableDeliveryIssue = (record) => {
      if (record.status === "failed") return "failed";
      if (record.status === "retryable_failure") return "retry_pending";
      if (["unknown", "review_required"].includes(record.status)) return "needs_review";
      return "";
    };
    const isInitialAssignmentPurpose = (purpose) => !purpose || [
      "schedule_assignment_email_notification", "schedule_initial_notification",
    ].includes(purpose);
    const issueTypeFor = (record, channel) => {
      const intentType = NOTIFICATION_INTENT_TYPES.includes(record.purpose || record.intentType)
        ? record.purpose || record.intentType
        : channel === "sms" ? "schedule_initial_notification" : "schedule_assignment_email_notification";
      return intentType;
    };
    const acceptedEvidenceFor = (record, memberId) => {
      const recordOwner = String(record.recipientId || record.memberId || "");
      const acceptedMembers = Array.isArray(record.acceptedMembers) ? record.acceptedMembers.map(String) : [];
      const ownerMatches = recordOwner === memberId || (!recordOwner && acceptedMembers.length === 1 && acceptedMembers[0] === memberId);
      if (!ownerMatches || (acceptedMembers.length && !acceptedMembers.includes(memberId))) return [];
      const receipts = Array.isArray(record.acceptedReceipts) ? record.acceptedReceipts : [];
      if (receipts.length) {
        return receipts.flatMap((receipt) => {
          const receiptOwner = String(receipt?.recipientId || receipt?.memberId || "");
          if (receiptOwner && receiptOwner !== memberId) return [];
          if (acceptedMembers.length > 1 && receiptOwner !== memberId) return [];
          if (receipt?.event && receipt.event !== "schedule.assigned") return [];
          const channel = receipt?.channel || record.channel || "";
          if (channel !== "email" && channel !== "sms") return [];
          if (!receipt?.providerMessageId && !receipt?.attemptId && !receipt?.acceptedAt) return [];
          const purpose = receipt?.purpose || record.purpose || record.intentType || "";
          if (!isInitialAssignmentPurpose(purpose)) return [];
          return [{ channel, purpose: issueTypeFor({ ...record, purpose }, channel),
            acceptedAt: receipt?.acceptedAt || record.providerAcceptedAt || record.sentAt || record.updatedAt || "" }];
        });
      }
      if (acceptedMembers.length > 1 || !isScheduleAssignmentCoverageAccepted(record, memberId) ||
          !isInitialAssignmentPurpose(record.purpose || record.intentType || "")) return [];
      const channels = Array.isArray(record.acceptedChannels) && record.acceptedChannels.length
        ? record.acceptedChannels : [record.channel || ""];
      return [...new Set(channels.filter((channel) => channel === "email" || channel === "sms"))]
        .map((channel) => ({ channel, purpose: issueTypeFor(record, channel),
          acceptedAt: record.providerAcceptedAt || record.sentAt || record.updatedAt || "" }));
    };

    const issueEvents = [];
    const rows = assignments.map(({ memberId, occurrenceId, cellKey, assignmentCreatedAt }) => {
      const key = `${occurrenceId}#${cellKey}`;
      const assignmentGeneration = assignmentCreatedAt ? hashValue(JSON.stringify([memberId, assignmentCreatedAt])) : "";
      const candidates = recordsByOccurrence.get(key) || [];
      const matching = candidates.filter((record) => {
        const recordOwner = String(record.recipientId || record.memberId || "");
        const acceptedMembers = Array.isArray(record.acceptedMembers) ? record.acceptedMembers.map(String) : [];
        const ownerMatches = recordOwner === memberId || (!recordOwner && acceptedMembers.length === 1 && acceptedMembers[0] === memberId);
        const generationMatches = assignmentGeneration
          ? record.assignmentGeneration === assignmentGeneration
          : !record.assignmentGeneration && String(record.occurrence || "") === key;
        return ownerMatches && (!acceptedMembers.length || acceptedMembers.includes(memberId)) && generationMatches;
      });
      const acceptedEvidence = matching.flatMap((record) => acceptedEvidenceFor(record, memberId));
      const acceptedChannels = [...new Set(acceptedEvidence.map((row) => row.channel))];
      const acceptedAt = acceptedEvidence.map((row) => row.acceptedAt)
        .filter((value) => Number.isFinite(Date.parse(value))).sort().at(-1) || "";
      const currentAssignment = assignmentByCell.get(key);
      const generation = assignmentGeneration || "legacy";
      for (const evidence of acceptedEvidence) {
        const at = Date.parse(evidence.acceptedAt || "");
        issueEvents.push({
          key: `${key}|${memberId}|${generation}|${evidence.channel}|${evidence.purpose}`,
          current: currentAssignment,
          kind: "success",
          category: "",
          channel: evidence.channel,
          intentType: evidence.purpose,
          timestamp: evidence.acceptedAt,
          at,
          deliveryConfirmed: false,
        });
      }
      const deliveryStates = [...new Set(matching.map((record) => record.status).filter((status) =>
        ["sending", "retryable_failure", "failed", "unknown", "review_required", "suppressed"].includes(status)))];
      const ambiguousEvidence = candidates.some((record) => {
        const recordOwner = String(record.recipientId || record.memberId || "");
        const owners = Array.isArray(record.acceptedMembers) ? record.acceptedMembers.map(String) : [];
        if (recordOwner && recordOwner !== memberId) return false;
        if (owners.length && !owners.includes(memberId)) return false;
        if (owners.length > 1 && acceptedEvidenceFor(record, memberId).length === 0) return true;
        return (!recordOwner && owners.length === 0) ||
          Boolean(assignmentGeneration && !record.assignmentGeneration) ||
          Boolean(!assignmentGeneration && record.assignmentGeneration);
      });
      const deliveryIssues = matching.flatMap((record) => {
        const category = actionableDeliveryIssue(record);
        const channel = record.channel;
        const purpose = record.purpose || record.intentType || "";
        if (!category || (channel !== "email" && channel !== "sms") || !isInitialAssignmentPurpose(purpose)) return [];
        const intentType = issueTypeFor(record, channel);
        const timestamp = String(record.updatedAt || record.providerAcceptedAt || record.sentAt || "");
        return [{ category, channel, intentType, updatedAt: timestamp, at: Date.parse(timestamp) }];
      });
      for (const issue of deliveryIssues) {
        issueEvents.push({
          key: `${key}|${memberId}|${generation}|${issue.channel}|${issue.intentType}`,
          current: currentAssignment,
          kind: "issue",
          category: issue.category,
          channel: issue.channel,
          intentType: issue.intentType,
          timestamp: issue.updatedAt,
          at: issue.at,
          deliveryFailed: false,
        });
      }
      const coverageState = acceptedChannels.length ? "covered"
        : deliveryStates.some((status) => ["unknown", "review_required"].includes(status)) ? "needs_review"
          : deliveryStates.includes("sending") ? "sending"
            : deliveryStates.includes("retryable_failure") ? "waiting_to_retry"
              : deliveryStates.includes("failed") ? "failed"
                : deliveryStates.includes("suppressed") ? "not_sent"
                : ambiguousEvidence ? "unknown"
                    : complete && deliveryStates.length === 0 ? "not_contacted" : "unknown";
      return { memberId, occurrenceId, cellKey, assignmentCreatedAt, coverageState, acceptedChannels,
        acceptedAt, deliveryStates, communicationIssues: [] };
    });

    const intentRecords = await queryDocs(COLLECTIONS.notificationIntents, [
      { field: "churchId", value: churchId },
      { field: "sourceId", value: schedule.scheduleId },
      { field: "sourceType", value: "team_schedule" },
    ], {
      limit: 1001,
      includeDocumentId: true,
      select: ["churchId", "sourceId", "sourceType", "intentId", "intentType", "channel", "memberId", "recipientId",
        "status", "createdAt", "updatedAt", "occurrenceId", "cellKey", "assignmentCoverage", "assignmentGeneration",
        "assignmentCreatedAt", "attemptId", "attemptOutcome", "replacementState", "replacementResolvedAt",
        "originalMemberId", "vacancyGeneration", "originalAssignmentCreatedAt", "originalDeclineRespondedAt"],
    });
    const { byIntent: smsAttempts, complete: smsAttemptsComplete } = await loadScheduleCoverageAttempts(churchId, intentRecords.filter((intent) =>
      intent.channel === "sms" && intent.attemptId,
    ));
    const issuesComplete = intentRecords.length <= 1000 && smsAttemptsComplete;
    for (const intent of intentRecords) {
      const channel = intent.channel;
      if (channel !== "email" && channel !== "sms") continue;
      const intentType = NOTIFICATION_INTENT_TYPES.includes(intent.intentType) ? intent.intentType
        : channel === "email" ? "schedule_assignment_email_notification" : "schedule_initial_notification";
      const attempt = smsAttempts.get(intent.intentId || intent.id);
      const attemptStatus = attempt?.status || "";
      const attemptOutcome = attempt?.outcome || intent.attemptOutcome || "";
      const isReplacement = intent.intentType === "replacement_request";
      const resolvedReplacement = isReplacement && (intent.replacementResolvedAt ||
        RESOLVED_REPLACEMENT_STATES.has(intent.replacementState || ""));
      if (resolvedReplacement || intent.status === "suppressed" || intent.status === "canceled") continue;

      let category = "";
      if (["failed", "undelivered"].includes(attemptStatus)) category = "delivery_failed";
      else if (["unknown", "review_required"].includes(intent.status) || attemptOutcome === "unknown") category = "needs_review";
      else if (intent.status === "retryable_failure") category = "retry_pending";
      else if (intent.status === "failed") category = "failed";
      else if (isReplacement && intent.replacementState === "delivery_review_required") category = "needs_review";
      const timestamp = String(attempt?.updatedAt || intent.updatedAt || intent.createdAt || "");
      const at = Date.parse(timestamp);

      if (isReplacement) {
        const occurrenceId = String(intent.occurrenceId || "");
        const cellKey = String(intent.cellKey || "");
        const current = assignmentByCell.get(`${occurrenceId}#${cellKey}`);
        const currentResponse = readAssignmentResponse(schedule.responses?.[occurrenceId]?.[cellKey], current?.memberId);
        const generation = replacementVacancyGeneration({ schedule, occurrenceId, cellKey, hashValue });
        if (!current || current.memberId !== intent.originalMemberId || currentResponse.response !== "declined") continue;
        if (!intent.vacancyGeneration || intent.vacancyGeneration !== generation) {
          current.communicationIssues.push({ category: "needs_review", channel, intentType, updatedAt: timestamp });
          continue;
        }
        if (category) issueEvents.push({ key: `${occurrenceId}#${cellKey}|${current.memberId}|${generation}|${channel}|${intentType}`,
          current, kind: "issue", category, channel, intentType, timestamp, at,
          deliveryFailed: category === "delivery_failed" });
        else if (intent.status === "sending") issueEvents.push({ key: `${occurrenceId}#${cellKey}|${current.memberId}|${generation}|${channel}|${intentType}`,
          current, kind: "sending", category: "", channel, intentType, timestamp, at });
        else if (intent.status === "sent" || attemptStatus === "delivered") issueEvents.push({ key: `${occurrenceId}#${cellKey}|${current.memberId}|${generation}|${channel}|${intentType}`,
          current, kind: "success", category: "", channel, intentType, timestamp, at,
          deliveryConfirmed: attemptStatus === "delivered" });
        continue;
      }

      const savedRows = [
        ...(Array.isArray(intent.assignmentCoverage) ? intent.assignmentCoverage : []),
      ];
      if (!savedRows.length && intent.occurrenceId && intent.cellKey) savedRows.push(intent);
      for (const saved of savedRows) {
        const occurrenceId = String(saved.occurrenceId || "");
        const cellKey = String(saved.cellKey || "");
        const current = assignmentByCell.get(`${occurrenceId}#${cellKey}`);
        if (!current || current.memberId !== (intent.memberId || intent.recipientId)) continue;
        const savedGeneration = String(saved.assignmentGeneration || intent.assignmentGeneration || "");
        const savedCreatedAt = String(saved.assignmentCreatedAt || intent.assignmentCreatedAt || "");
        const currentGeneration = current.assignmentCreatedAt
          ? hashValue(JSON.stringify([current.memberId, current.assignmentCreatedAt])) : "";
        const generationMatches = current.assignmentCreatedAt
          ? (savedCreatedAt === current.assignmentCreatedAt || savedGeneration === currentGeneration) &&
            (!savedGeneration || savedGeneration === currentGeneration)
          : !savedCreatedAt && !savedGeneration;
        if (!generationMatches) {
          if (current.assignmentCreatedAt && !savedCreatedAt && !savedGeneration && category) {
            current.communicationIssues.push({ category: "needs_review", channel, intentType, updatedAt: timestamp });
          }
          continue;
        }
        const generation = currentGeneration || "legacy";
        const key = `${occurrenceId}#${cellKey}|${current.memberId}|${generation}|${channel}|${intentType}`;
        if (category) issueEvents.push({ key, current, kind: "issue", category, channel, intentType, timestamp, at,
          deliveryFailed: category === "delivery_failed" });
        else if (intent.status === "sending") issueEvents.push({ key, current, kind: "sending", category: "", channel, intentType, timestamp, at });
        else if (intent.status === "sent" || attemptStatus === "delivered") issueEvents.push({ key, current, kind: "success", category: "", channel, intentType, timestamp, at,
          deliveryConfirmed: attemptStatus === "delivered" });
      }
    }

    const eventsByIdentity = new Map();
    for (const event of issueEvents) {
      const events = eventsByIdentity.get(event.key) || [];
      events.push(event);
      eventsByIdentity.set(event.key, events);
    }
    for (const events of eventsByIdentity.values()) {
      const successfulRetries = events.filter((event) => event.kind === "success");
      for (const event of events) {
        if (event.kind !== "issue") continue;
        const resolvedLater = ["failed", "retry_pending", "delivery_failed"].includes(event.category) &&
          successfulRetries.some((success) => Number.isFinite(event.at) && Number.isFinite(success.at) &&
            success.at > event.at && (!event.deliveryFailed || success.deliveryConfirmed));
        if (resolvedLater) continue;
        event.current.communicationIssues.push({ category: event.category, channel: event.channel,
          intentType: event.intentType, updatedAt: event.timestamp });
      }
    }

    return {
      complete,
      ...(complete ? {} : { reason: "too_many_delivery_records" }),
      issuesComplete,
      ...(issuesComplete ? {} : { issuesReason: "too_many_history_records" }),
      rows: rows.map((row) => {
        const current = assignmentByCell.get(`${row.occurrenceId}#${row.cellKey}`);
        const issues = [...new Map([...(row.communicationIssues || []), ...(current?.communicationIssues || [])].map((issue) => [
          `${issue.category}|${issue.channel}|${issue.intentType}|${issue.updatedAt}`,
          issue,
        ])).values()];
        const { communicationIssues: _internalIssues, ...publicRow } = row;
        return { ...publicRow, communicationIssues: issues };
      }),
    };
  };

  const loadAttemptsForIntents = async (churchId, intents) => {
    const ids = [...new Set(intents.map((item) => normalize(item.intentId || item.id)).filter(Boolean))];
    const attempts = [];
    for (let index = 0; index < ids.length; index += 30) {
      attempts.push(...await queryDocs(COLLECTIONS.smsDeliveryAttempts, [
        { field: "churchId", value: churchId },
        { field: "notificationIntentId", op: "in", value: ids.slice(index, index + 30) },
      ], { limit: 300 }));
    }
    const byIntent = new Map();
    for (const attempt of attempts.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))) {
      if (!byIntent.has(attempt.notificationIntentId)) byIntent.set(attempt.notificationIntentId, attempt);
    }
    return byIntent;
  };

  const loadScheduleCoverageAttempts = async (churchId, intents) => {
    const ids = [...new Set(intents.map((item) => normalize(item.intentId || item.id)).filter(Boolean))];
    const attempts = [];
    let complete = true;
    for (let index = 0; index < ids.length; index += 30) {
      const page = await queryDocs(COLLECTIONS.smsDeliveryAttempts, [
        { field: "churchId", value: churchId },
        { field: "notificationIntentId", op: "in", value: ids.slice(index, index + 30) },
      ], { limit: 301 });
      if (page.length > 300) complete = false;
      attempts.push(...page.slice(0, 300));
    }
    const byIntent = new Map();
    for (const attempt of attempts.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))) {
      if (!byIntent.has(attempt.notificationIntentId)) byIntent.set(attempt.notificationIntentId, attempt);
    }
    return { byIntent, complete };
  };

  const isStaleSending = (item) => {
    const startedAt = new Date(item?.sendStartedAt || item?.approvedAt || 0).getTime();
    return Boolean(startedAt && Date.now() - startedAt > NOTIFICATION_SEND_STALE_AFTER_MS);
  };

  const markUnknownAfterInterruption = async (intent) => {
    const result = await reconcileDelivery({
      churchId: intent.churchId, intentId: intent.intentId, attemptId: intent.attemptId,
      expectedIntent: intent, recovery: true, isStaleSending,
      update: { status: "pending", outcome: "unknown", failureCode: "dispatch_interrupted" },
    });
    return result.intent || intent;
  };

  const messageFor = ({ intentType, church, schedule, occurrence, form, publicUrl, responseUrl, serviceName, positionName }) => {
    const churchName = normalize(church?.name) || "Your church";
    const currentServiceName = normalize(serviceName || occurrence?.name) || "an upcoming service";
    let date = "an upcoming date";
    if (occurrence?.serviceDate && /^\d{4}-\d{2}-\d{2}$/.test(occurrence.serviceDate)) {
      const [year, month, day] = occurrence.serviceDate.split("-").map(Number);
      date = new Date(Date.UTC(year, month - 1, day, 12)).toLocaleDateString("en-US", {
        timeZone: "UTC", weekday: "short", month: "short", day: "numeric",
      });
    } else if (occurrence?.startsAt) {
      const startsAt = new Date(occurrence.startsAt);
      if (!Number.isNaN(startsAt.getTime())) {
        try {
          date = startsAt.toLocaleDateString("en-US", {
            timeZone: church?.serviceTimeZone || "UTC",
            weekday: "short", month: "short", day: "numeric",
          });
        } catch {
          date = startsAt.toLocaleDateString("en-US", {
            timeZone: "UTC", weekday: "short", month: "short", day: "numeric",
          });
        }
      }
    }
    switch (intentType) {
      case "availability_request":
      case "availability_reminder":
        return buildTeamIntakeSms({
          churchName,
          formName: normalize(form?.name) || "availability",
          publicUrl,
          intentType,
          collectsAvailability: intakeFormCollectsServiceAvailability(form?.enabledFields, form?.availabilityOccurrences),
        }).body;
      case "assignment_notification":
        return `${churchName}: You are assigned to ${normalize(positionName) || "a volunteer position"} for ${currentServiceName} on ${date}. Respond here: ${responseUrl}. Reply STOP to opt out.`;
      case "assignment_confirmation":
        return `${churchName}: Your response for ${currentServiceName} on ${date} was recorded. View your assignment: ${responseUrl}. Reply STOP to opt out.`;
      case "schedule_change":
        return `${churchName}: Your assignment for ${currentServiceName} on ${date} changed. Review your schedule: ${responseUrl}. Reply STOP to opt out.`;
      case "replacement_request":
        return responseUrl
          ? `${churchName}: Replacement invitation: Would you be available to serve as ${normalize(positionName) || "a volunteer"} for ${currentServiceName} on ${date}? Review & Respond: ${responseUrl}. This is an invitation, not an assignment. Reply STOP to opt out.`
          : `${churchName}: Would you be available to serve as ${normalize(positionName) || "a volunteer"} for ${currentServiceName} on ${date}? Reply to your team lead. Your schedule changes only after they assign you. Reply STOP to opt out.`;
      default:
        return "";
    }
  };

  const formResponseDeadlinePassed = (form) => {
    const deadline = normalize(form?.responseDeadline || form?.endDate);
    return Boolean(deadline && deadline < new Date().toISOString().slice(0, 10));
  };

  const validateIntent = async (intent, { requireConsent = true, records = null, responseUrlOverride = "", requireMessagingReady = true,
    requireManualEnabled = !intent?.automaticAuthorization } = {}) => {
    if (!intent || !NOTIFICATION_INTENT_TYPES.includes(intent.intentType)) {
      throw httpError(404, "Message preview not found.");
    }
    if (!["team_schedule", "team_intake_recipient", "custom_message"].includes(intent.sourceType)) {
      throw httpError(409, "The source for this message is not supported.");
    }
    const churchId = normalize(intent.churchId);
    let schedule = null;
    let form = null;
    let recipient = null;
    let member = records?.member || null;
    let church = records?.church || null;
    let config = records?.config || null;
    let sourceContext = {};
    if (intent.sourceType === "custom_message") {
      if (intent.intentType !== "custom_message" || !intent.batchId || intent.sourceId !== intent.batchId) {
        throw httpError(409, "This message is no longer available.");
      }
      const batch = records?.batch || await getDoc(COLLECTIONS.notificationBatches, intent.batchId);
      if (!batch || batch.churchId !== churchId || batch.intentType !== "custom_message" ||
          !batch.selectedMemberIds?.includes(intent.memberId) || batch.message !== intent.message ||
          batch.status === "abandoned") throw httpError(409, "This message review changed.");
      member = member || await getDoc(COLLECTIONS.teamRosterMembers, intent.memberId);
      church = church || await getDoc(COLLECTIONS.churches, churchId);
      config = config || await getDoc(COLLECTIONS.churchMessagingConfigs, churchId);
      if (!church) throw httpError(409, "This church is no longer available.");
      sourceContext.batch = batch;
    } else if (intent.sourceType === "team_schedule") {
      const assignmentAutomation = intent.automaticAuthorization?.kind === "automatic_scheduling";
      if (intent.intentType === "schedule_change" && intent.scheduleChangeAuthorization) {
        sourceContext = await revalidateScheduleChangeRecipient({
          churchId, scheduleId: intent.sourceId, actorUid: intent.scheduleChangeAuthorization.actorUid,
          memberId: intent.memberId, reviewToken: intent.scheduleChangeAuthorization.reviewToken,
          operationId: intent.scheduleChangeAuthorization.operationId,
          responseUrl: responseUrlOverride || intent.approvalSnapshot?.responseUrl || "",
          responseExpiresAt: Number(intent.scheduleChangeAuthorization.responseExpiresAt || 0),
        }) || {};
        if (!sourceContext.eligible) {
          const outcome = sourceContext.outcome || "stale_review";
          const statusCode = outcome === "permission_denied" ? 403
            : outcome === "retryable" ? 503 : 409;
          const error = httpError(statusCode, sourceContext.reason || "This reviewed schedule update changed.");
          error.scheduleChangeOutcome = outcome;
          throw error;
        }
        schedule = sourceContext.schedule;
        member = member || sourceContext.member;
      } else if (records) {
        schedule = records.schedule;
        if (intent.intentType === "schedule_initial_notification" || assignmentAutomation) {
          sourceContext = {
            schedule,
            member,
            church,
            assignments: getScheduleMemberAssignments({ schedule, memberId: intent.memberId, positions: records.positions || [] }),
            serviceTimeZone: records.serviceTimeZone || "UTC",
            responseUrl: records.responseUrl || "",
          };
        }
      }
      else {
        const contextIntent = assignmentAutomation ? { ...intent, intentType: "schedule_initial_notification" } : intent;
        sourceContext = await resolveScheduleNotificationContext(contextIntent, { responseUrlOverride }) || {};
        schedule = sourceContext.schedule;
      }
      if (!church) church = sourceContext.church || await getDoc(COLLECTIONS.churches, churchId);
      if (!member) member = sourceContext.member || await getDoc(COLLECTIONS.teamRosterMembers, intent.memberId);
      if (!config) config = await getDoc(COLLECTIONS.churchMessagingConfigs, churchId);
      if (!schedule || schedule.churchId !== churchId || schedule.archivedAt || !church) throw httpError(409, "The source schedule is no longer available.");
      if (schedule.published === false) throw httpError(409, "Publish this schedule before sending messages.");
      if (intent.intentType !== "schedule_initial_notification" && !sourceContext.positionName) {
        const positionId = String(intent.cellKey || "").split("::")[0];
        const position = positionId ? await getDoc(COLLECTIONS.teamPositions, positionId) : null;
        sourceContext.positionName = position?.name || position?.label || "volunteer position";
      }
    } else {
      form = records?.form || null;
      recipient = records?.recipient || null;
      if (!records) {
        sourceContext = await resolveAvailabilityNotificationContext(intent) || {};
        form = sourceContext.form;
        recipient = sourceContext.recipient;
        member = sourceContext.member;
        church = sourceContext.church;
      }
      if (!church) church = await getDoc(COLLECTIONS.churches, churchId);
      if (!config) config = await getDoc(COLLECTIONS.churchMessagingConfigs, churchId);
      if (!form || form.churchId !== churchId || form.archivedAt || !form.active ||
          (intent.automaticAuthorization?.kind !== "automatic_availability" && formResponseDeadlinePassed(form))) {
        throw httpError(409, "This intake form is closed or its response deadline has passed.");
      }
      if (
        !recipient ||
        recipient.churchId !== churchId ||
        recipient.formId !== form.formId ||
        recipient.revokedAt ||
        recipient.memberId !== intent.memberId
      ) {
        throw httpError(409, "This individual intake request is no longer available.");
      }
      const audienceType = normalizeAvailabilityAudience(intent.audienceType, intent.intentType);
      if (recipient.respondedAt && audienceType !== "specific") {
        throw httpError(409, "This volunteer has already responded.");
      }
      if (form.purpose === "team_availability" && !(await isAvailabilityRecipientInFormScope({
        churchId,
        formId: form.formId,
        recipientId: recipient.recipientId || intent.recipientId || intent.sourceId,
        memberId: intent.memberId,
      }))) {
        throw httpError(409, "This volunteer is no longer part of this form's teams.");
      }
      if (audienceType === "not_contacted" || audienceType === "nonresponders" || intent.intentType === "availability_reminder") {
        const priorRequest = await getAvailabilityRequestHistory({
          churchId, formId: form.formId, recipientId: recipient.recipientId,
          excludeIntentId: intent.intentId,
        });
        const automaticAvailability = intent.automaticAuthorization?.kind === "automatic_availability";
        const dualChannelInitial = automaticAvailability && intent.intentType === "availability_request" &&
          intent.automaticAuthorization.effectiveChannel === "both";
        const duplicateInitialForChannel = dualChannelInitial
          ? priorRequest.hasAcceptedInitialSmsRequest || priorRequest.hasUncertainInitialSmsRequest ||
            priorRequest.hasAcceptedSmsReminder || priorRequest.hasUncertainSmsReminder ||
            priorRequest.hasAcceptedEmailReminder || priorRequest.hasUncertainEmailReminder
          : priorRequest.hasAcceptedRequest || priorRequest.hasUncertainRequest;
        if (audienceType === "not_contacted" && duplicateInitialForChannel) {
          throw httpError(409, priorRequest.hasUncertainRequest
            ? "We couldn't confirm whether a previous message was sent. Review this volunteer before sending a new message."
            : "This volunteer has already received a message. Review the recipients again.");
        }
        const uncertainSameChannelReminder = automaticAvailability
          ? priorRequest.hasUncertainSmsReminder
          : priorRequest.hasUncertainRequest;
        if ((audienceType === "nonresponders" || intent.intentType === "availability_reminder") && uncertainSameChannelReminder) {
          throw httpError(409, "We couldn't confirm whether a previous message was sent. Check message history before sending a reminder.");
        }
        const initialEmailAcceptance = intent.intentType === "availability_reminder" && intent.automaticAuthorization?.kind === "automatic_availability"
          ? await getAvailabilityEmailInitialAcceptance({ churchId, cycleId: intent.cycleId || intent.automaticAuthorization.cycleId,
              formId: form.formId, recipientId: recipient.recipientId })
          : null;
        if (intent.intentType === "availability_reminder" && !priorRequest.hasAcceptedInitialRequest &&
            !Number.isFinite(Date.parse(initialEmailAcceptance?.acceptedAt || ""))) {
          throw httpError(409, "A previously sent request is required before sending a reminder.");
        }
      }
    }
    if (!member || member.churchId !== churchId || member.archivedAt) throw httpError(409, "This volunteer is no longer active on this church roster.");
    let occurrence = null;
    if (intent.sourceType === "team_schedule") {
      const assignmentAutomation = intent.automaticAuthorization?.kind === "automatic_scheduling";
      if (intent.intentType === "schedule_change" && intent.scheduleChangeAuthorization) {
        if (!Array.isArray(sourceContext.slots) || !sourceContext.slots.length ||
            sourceContext.channel !== "sms" || !sourceContext.destination) {
          throw httpError(409, "The reviewed schedule update or phone number changed.");
        }
      } else if (intent.intentType === "schedule_initial_notification" || assignmentAutomation) {
        const contextIntent = assignmentAutomation ? { ...intent, intentType: "schedule_initial_notification" } : intent;
        sourceContext = { ...sourceContext, ...await resolveScheduleNotificationContext(contextIntent, { responseUrlOverride }) };

        sourceContext.assignments ||= getScheduleMemberAssignments({
          schedule,
          memberId: intent.memberId,
          positions: sourceContext.positions || [],
        });
        if (!sourceContext.assignments.length) throw httpError(409, "This volunteer no longer has assignments on this schedule.");
      } else {
        occurrence = (schedule.occurrences || []).find((item) => item?.occurrenceId === intent.occurrenceId);
        if (!occurrence) throw httpError(409, "This service occurrence has changed or was removed.");
        const cell = (schedule.assignments?.[intent.occurrenceId] || {})[intent.cellKey];
        const holderId = typeof cell === "string" ? cell : cell?.primaryMemberId || "";
        if (intent.intentType === "assignment_notification" && (!schedule.sentAt || holderId !== intent.memberId)) {
          throw httpError(409, "This assignment is no longer published for this volunteer.");
        }
        if (intent.intentType === "assignment_confirmation" && (holderId !== intent.memberId || schedule.responses?.[intent.occurrenceId]?.[intent.cellKey]?.response !== "accepted")) {
          throw httpError(409, "This accepted assignment response is no longer current.");
        }
        if (intent.intentType === "schedule_change" && !schedule.sentAt) {
          throw httpError(409, "This schedule change is not published yet.");
        }
        if (intent.intentType === "replacement_request") {
        if (intent.replacementResolvedAt) throw httpError(409, "This vacancy has already been resolved.");
        const invitationExpiry = Date.parse(intent.expiresAt || "");
        if (intent.dispatchAuthorizationAt && !Number.isFinite(invitationExpiry)) {
          throw httpError(409, "This invitation has no valid saved expiry. Prepare a new invitation.");
        }
        if (Number.isFinite(invitationExpiry) && invitationExpiry <= Date.now()) {
          throw httpError(409, "This invitation has expired. Prepare a new invitation.");
        }
        const response = schedule.responses?.[intent.occurrenceId]?.[intent.cellKey]?.response;
        if (holderId) {
          if (holderId !== intent.originalMemberId || response !== "declined") {
            throw httpError(409, "This replacement invitation no longer matches the declined assignment.");
          }
        }
        if (holderId === intent.memberId) {
          throw httpError(409, "The volunteer who declined cannot receive their own replacement invitation.");
        }
        const candidate = await validateReplacementCandidate({
          churchId, scheduleId: schedule.scheduleId || schedule.id || intent.sourceId,
          occurrenceId: intent.occurrenceId, cellKey: intent.cellKey, memberId: intent.memberId,
          originalMemberId: intent.originalMemberId || "",
        });
        const claimId = intent.vacancyClaimId || replacementVacancyClaimId({
          churchId, scheduleId: intent.sourceId, occurrenceId: intent.occurrenceId, cellKey: intent.cellKey, hashValue,
        });
        const claim = records && Object.hasOwn(records, "replacementClaim")
          ? records.replacementClaim
          : await getDoc(COLLECTIONS.notificationBatches, claimId);
        const generation = replacementVacancyGeneration({
          schedule: candidate.schedule, occurrenceId: intent.occurrenceId, cellKey: intent.cellKey, hashValue,
        });
        if (!claim || claim.churchId !== churchId || claim.scheduleId !== intent.sourceId ||
            claim.occurrenceId !== intent.occurrenceId || claim.cellKey !== intent.cellKey ||
            claim.intentId !== intent.intentId || claim.memberId !== intent.memberId ||
            claim.status !== "active" || claim.releasedAt ||
            generation !== intent.vacancyGeneration ||
            (claim.vacancyGeneration && claim.vacancyGeneration !== generation)) {
          throw httpError(409, "This invitation is no longer the active request for this vacancy.");
        }
        sourceContext = { ...sourceContext, ...candidate };
        if (intent.channel !== "email") {
          const serviceStartsAt = Date.parse(candidate.occurrence?.startsAt || "");
          if (!Number.isFinite(serviceStartsAt) || serviceStartsAt <= Date.now()) {
            throw httpError(409, "This service has started or no longer has a valid start time.");
          }
          const responseUrl = createReplacementInvitationResponseUrl({
            payload: { invitationId: intent.intentId, churchId, memberId: intent.memberId },
            expiresAtMs: serviceStartsAt,
          });
          if (responseUrlOverride && responseUrlOverride !== responseUrl) {
            throw httpError(409, "The invitation response link changed. Review the current message again.");
          }
          sourceContext.responseUrl = responseUrl;
        }
        }
      }
    } else if (intent.sourceType === "team_intake_recipient" && !["availability_request", "availability_reminder"].includes(intent.intentType)) {
      throw httpError(409, "This notification type does not match an intake request.");
    }
    const normalizedConfig = normalizeChurchMessagingConfig(config, churchId);
    if (requireMessagingReady && (normalizedConfig?.churchId !== churchId ||
        !isSmsConfigurationReady(normalizedConfig, { requireManualEnabled }))) {
      throw httpError(503, SMS_MESSAGING_UNAVAILABLE_ERROR);
    }
    const eligibility = resolveSmsMemberEligibility({ member, churchId, consent: null });
    const consent = eligibility.phoneNumber
      ? records
        ? records.consent
        : await getSmsConsentForChurchPhone(churchId, eligibility.phoneNumber)
      : null;
    const finalEligibility = resolveSmsMemberEligibility({ member, churchId, consent });
    if (intent.intentType === "schedule_change" && intent.scheduleChangeAuthorization &&
        sourceContext.destination !== finalEligibility.phoneNumber) {
      throw httpError(409, "The volunteer's mobile number changed after this SMS was reviewed.");
    }
    if (requireConsent && !finalEligibility.eligible) {
      const messages = {
        no_mobile: "This volunteer does not have a valid mobile number.",
        consent_needed: "SMS consent is needed for this phone number.",
        opted_out: "This phone number has opted out of SMS.",
      };
      throw httpError(400, messages[finalEligibility.status]);
    }
    if (intent.intentType === "schedule_change" && intent.scheduleChangeAuthorization &&
        finalEligibility.eligible && !await isUniqueSmsMemberPhone({ churchId, memberId: intent.memberId,
          phoneNumber: finalEligibility.phoneNumber })) {
      throw httpError(409, "This mobile number is shared by more than one active church volunteer.");
    }
    if (intent.automaticAuthorization) {
      if (member.status && ["inactive", "archived"].includes(member.status)) throw httpError(409, "This volunteer is inactive on the church roster.");
      const teamId = String(intent.teamId || schedule?.teamId || "");
      const team = teamId ? await getDoc(COLLECTIONS.teams, teamId) : null;
      const membershipState = member.teamMemberships?.[teamId];
      const availabilityAutomatic = intent.automaticAuthorization.kind === "automatic_availability";
      if (!team || team.churchId !== churchId || team.archivedAt ||
          (!availabilityAutomatic && !team.memberIds?.includes(intent.memberId)) ||
          membershipState?.active === false || membershipState?.status === "inactive") {
        throw httpError(409, availabilityAutomatic
          ? "This volunteer is no longer active in the availability form's team scope."
          : "This volunteer is no longer active on the schedule's team.");
      }
      if (availabilityAutomatic && !(await isAvailabilityRecipientInFormScope({
        churchId, formId: intent.formId, recipientId: intent.recipientId, memberId: intent.memberId,
      }))) throw httpError(409, "This volunteer is no longer part of this form's teams.");
      if (destinationFingerprintFor(finalEligibility.phoneNumber) !== intent.automaticAuthorization.destinationFingerprint) {
        throw httpError(409, "The volunteer's mobile number changed after this SMS was prepared.");
      }
      if (!await isUniqueSmsMemberPhone({ churchId, memberId: intent.memberId, phoneNumber: finalEligibility.phoneNumber })) {
        throw httpError(409, "This mobile number is shared by more than one active church volunteer.");
      }
      if (member.userId) {
        const [membership, user] = await Promise.all([
          getDoc(COLLECTIONS.memberships, `${churchId}_${member.userId}`), getDoc(COLLECTIONS.users, member.userId),
        ]);
        if (!membership || membership.status !== "active" || !user || user.disabled === true || user.disabledAt || user.archivedAt) {
          throw httpError(409, "The linked volunteer account is no longer active.");
        }
        const preferenceCategory = availabilityAutomatic ? "availabilityRequests" : "scheduleAssignments";
        if (!isNotificationEnabled(preferenceCategory,
          normalizeNotificationPreferences(membership.notifications)[preferenceCategory])) {
          throw httpError(409, availabilityAutomatic
            ? "Availability requests are turned off in this account's notification preferences."
            : "Schedule assignments are turned off in this account's notification preferences.");
        }
      }
    }
    const currentMessage = intent.automaticAuthorization?.kind === "automatic_scheduling"
      ? intent.automaticAuthorization.message
      : intent.sourceType === "custom_message"
      ? sourceContext.batch.message
      : intent.sourceType === "team_intake_recipient"
      ? buildTeamIntakeSms({ churchName: church?.name, formName: form.name, publicUrl: responseUrlOverride || sourceContext.publicUrl, intentType: intent.intentType, collectsAvailability: intakeFormCollectsServiceAvailability(form.enabledFields, form.availabilityOccurrences), periodLabel: intent.automaticAuthorization?.periodLabel || "", responseDeadline: intent.automaticAuthorization?.responseDeadlineLabel || "" }).body
      : intent.intentType === "schedule_initial_notification"
        ? buildScheduleInitialSmsMessage({ churchName: church?.name, assignments: sourceContext.assignments, responseUrl: responseUrlOverride || sourceContext.responseUrl, timeZone: sourceContext.serviceTimeZone, schedule })
        : intent.intentType === "schedule_change" && intent.scheduleChangeAuthorization
          ? sourceContext.message
        : messageFor({ intentType: intent.intentType, church, schedule, occurrence, ...sourceContext, responseUrl: responseUrlOverride || sourceContext.responseUrl });
    if (intent.sourceType === "team_schedule" && intent.sourceVersion && intent.sourceVersion !== normalize(schedule.updatedAt) &&
        !["assignment_notification", "schedule_initial_notification", "schedule_change"].includes(intent.intentType)) {
      throw httpError(409, "The schedule changed after this preview. Refresh the message preview.");
    }
    const cell = schedule?.assignments?.[intent.occurrenceId]?.[intent.cellKey];
    const holderId = typeof cell === "string" ? cell : cell?.primaryMemberId || "";
    const positionName = normalize(sourceContext.positionName);
    const sourceMaterial = intent.automaticAuthorization?.kind === "automatic_scheduling"
      ? { scheduleId: schedule.scheduleId || intent.sourceId, published: schedule.published === true,
          purpose: intent.automaticAuthorization.purpose, actionId: intent.automaticAuthorization.actionId,
          assignmentCoverage: intent.automaticAuthorization.assignmentCoverage,
          assignments: (sourceContext.assignments || []).map((assignment) => ({
            occurrenceId: assignment.occurrenceId, serviceName: assignment.serviceName,
            serviceDate: assignment.serviceDate, startsAt: assignment.startsAt,
            positions: (assignment.positions || []).map(({ positionId, positionName }) => ({ positionId, positionName })),
          })),
          personalAccessExpiresAt: sourceContext.personalAccessExpiresAt || "",
          responseUrl: sourceContext.responseUrl || "" }
      : intent.sourceType === "custom_message"
      ? { batchId: intent.batchId, message: sourceContext.batch.message, memberId: intent.memberId }
      : intent.sourceType === "team_intake_recipient"
      ? {
          formId: form.formId, name: form.name, startDate: form.startDate, endDate: form.endDate,
          responseDeadline: form.responseDeadline || form.endDate, teamIds: form.teamIds || [],
          availabilityOccurrences: form.availabilityOccurrences || [], enabledFields: form.enabledFields || [],
          recipientId: recipient.recipientId, recipientMemberId: recipient.memberId,
          respondedAt: recipient.respondedAt || "", revokedAt: recipient.revokedAt || "",
        }
      : intent.intentType === "schedule_initial_notification"
        ? {
            scheduleId: schedule.scheduleId || intent.sourceId,
            published: schedule.published !== false,
            ...(sourceContext.personalAccessExpiresAt ? { personalAccessExpiresAt: sourceContext.personalAccessExpiresAt, personalAccessUrl: sourceContext.responseUrl } : {}),
            assignments: sourceContext.assignments.map((assignment) => ({
              occurrenceId: assignment.occurrenceId,
              serviceName: assignment.serviceName,
              serviceDate: assignment.serviceDate,
              startsAt: assignment.startsAt,
              positions: assignment.positions.map(({ positionId, positionName }) => ({ positionId, positionName })),
            })),
          }
        : intent.intentType === "schedule_change" && intent.scheduleChangeAuthorization
          ? { scheduleId: schedule.scheduleId || intent.sourceId, published: schedule.published !== false,
              operationId: intent.scheduleChangeAuthorization.operationId,
              recipientScope: sourceContext.signedRecipient,
              assignments: (sourceContext.slots || []).map((row) => ({
                occurrenceId: row.occurrenceId, logicalOccurrenceId: row.logicalOccurrenceId,
                cellKey: row.cellKey, assignmentGeneration: row.assignmentGeneration || "",
                assignmentStatus: row.assignmentStatus, purpose: row.purpose, positionId: row.positionId,
              })), responseUrl: responseUrlOverride || "" }
        : {
          scheduleId: schedule.scheduleId || intent.sourceId, published: Boolean(schedule.sentAt),
          occurrenceId: occurrence.occurrenceId, serviceName: occurrence.name || "",
          startsAt: occurrence.startsAt || "", cellKey: intent.cellKey, holderId,
          positionName, response: schedule.responses?.[intent.occurrenceId]?.[intent.cellKey]?.response || "",
        };
    return {
      schedule, form, recipient, member, church, config: normalizedConfig, occurrence,
      phoneNumber: finalEligibility.phoneNumber, message: currentMessage,
      eligibilityStatus: finalEligibility.status, consent,
      sourceFingerprint: sourceContext.sourceFingerprint || hashValue(JSON.stringify(sourceMaterial)),
      responseUrl: responseUrlOverride || sourceContext.responseUrl || sourceContext.publicUrl || "",
    };
  };

  const approvalVersionFor = (intent, validated) => hashValue(JSON.stringify({
    intentId: intent.intentId,
    churchId: intent.churchId,
    intentType: intent.intentType,
    audienceType: intent.audienceType || "",
    memberId: intent.memberId,
    recipientId: intent.recipientId || "",
    sourceFingerprint: validated.sourceFingerprint,
    availabilityAccessFingerprint: validated.availabilityAccessFingerprint || "",
    phoneNumber: validated.phoneNumber || "",
    consent: {
      status: validated.consent?.status || "",
      verifiedAt: validated.consent?.verifiedAt || "",
      consentedAt: validated.consent?.consentedAt || "",
      optedOutAt: validated.consent?.optedOutAt || "",
    },
    message: validated.message,
    segmentCount: measureSmsMessage(validated.message).segmentCount,
  }));

  const prepareIntentReview = async (intent, { authorizationFingerprint = "", authorizedByUid = "" } = {}) => {
    const prior = intent.approvalSnapshot;
    const stillFresh = prior && Number(prior.expiresAt || 0) > Date.now();
    const validated = await validateIntent(intent, {
      requireConsent: false,
      responseUrlOverride: stillFresh ? prior.responseUrl || "" : "",
    });
    validated.availabilityAccessFingerprint = authorizationFingerprint;
    const approvalVersion = validated.eligibilityStatus === "enabled"
      ? approvalVersionFor(intent, validated)
      : "";
    const reviewedAt = nowIso();
    const snapshot = approvalVersion ? {
      approvalVersion,
      sourceFingerprint: validated.sourceFingerprint,
      approvalBindingFingerprint: approvalBindingFingerprintFor(intent, validated, authorizationFingerprint, authorizedByUid),
      phoneHash: hashValue(validated.phoneNumber),
      phoneNumberSnapshot: validated.phoneNumber,
      phoneLast4: String(validated.phoneNumber || "").slice(-4),
      availabilityAccessFingerprint: authorizationFingerprint,
      segmentCount: measureSmsMessage(validated.message).segmentCount,
      responseUrl: validated.responseUrl || "",
      reviewedAt,
      expiresAt: Date.now() + NOTIFICATION_PREVIEW_TTL_MS,
    } : null;
    const reviewedIntent = await mutateIntent(intent.churchId, intent.intentId, (current, attempt) => {
      if (!current || current.churchId !== intent.churchId) throw httpError(404, "Message preview not found.");
      if (!["preview", "ready", "failed"].includes(current.status) || current.providerMessageId ||
          current.providerAcceptedAttemptId || hasConfirmedSmsEvidence(attempt) || attempt?.outcome === "unknown") {
        throw httpError(409, "This message is no longer available for preview.");
      }
      if (["attemptId", "batchId", "sourceType", "sourceId", "sourceVersion", "intentType", "audienceType", "memberId", "recipientId", "formId", "occurrenceId", "cellKey", "reminderRound"]
        .some((key) => normalize(current[key]) !== normalize(intent[key]))) {
        throw httpError(409, "This preview changed or expired. Review the current message and confirm again.");
      }
      return { message: validated.message, approvalSnapshot: snapshot, updatedAt: reviewedAt };
    });
    return {
      intent: { ...reviewedIntent, intentId: intent.intentId },
      validated,
      approvalVersion,
      eligible: Boolean(approvalVersion),
    };
  };

  const reviewStillMatches = (intent, validated, approvalVersion, authorizationFingerprint = "", { allowExpired = false } = {}) => {
    const snapshot = intent.approvalSnapshot;
    if (!snapshot || !Number(snapshot.expiresAt) || (!allowExpired && Number(snapshot.expiresAt) <= Date.now())) return false;
    if (!approvalVersion || approvalVersion !== snapshot.approvalVersion) return false;
    if (validated.eligibilityStatus !== "enabled" || validated.message !== intent.message) return false;
    if (snapshot.phoneHash !== hashValue(validated.phoneNumber)) return false;
    if (snapshot.sourceFingerprint !== validated.sourceFingerprint) return false;
    if ((snapshot.availabilityAccessFingerprint || "") !== authorizationFingerprint) return false;
    validated.availabilityAccessFingerprint = authorizationFingerprint;
    return approvalVersionFor(intent, validated) === snapshot.approvalVersion;
  };

  const prepareScheduleChangeSmsOperation = async ({ action, now = Date.now() } = {}) => {
    if (!action || action.operationType !== "schedule_change" || action.channel !== "sms" ||
        !action.actionId || !action.reviewToken || !Array.isArray(action.recipientScopes) || !action.recipientScopes.length) {
      throw httpError(409, "The reviewed schedule update SMS operation is incomplete.");
    }
    const responseExpiresAt = Date.parse(action.authorizedAt || "") + 120 * 24 * 60 * 60 * 1000;
    const intents = [];
    const approvedRecipients = [];
    for (const scope of action.recipientScopes) {
      const memberId = normalize(scope.memberId);
      const intentId = normalize(scope.intentId);
      if (!memberId || !intentId || !Array.isArray(scope.slots) || !scope.slots.length) {
        throw httpError(409, "A reviewed schedule update has incomplete SMS assignment scope.");
      }
      const access = await authorizeScheduleActor({ churchId: action.churchId, scheduleId: action.scheduleId,
        actorUid: action.operatorUid,
        cellKeys: [...new Set(scope.slots.map((slot) => String(slot.cellKey || "")).filter(Boolean))] });
      const authorizationFingerprint = accessFingerprintFor(access);
      const scheduleContext = await resolveScheduleNotificationContext({ churchId: action.churchId,
        sourceType: "team_schedule", sourceId: action.scheduleId, memberId,
        intentType: "schedule_initial_notification" }, { preparePersonalAccess: true });
      const responseUrl = String(scheduleContext?.responseUrl || "");
      if (!responseUrl || Date.parse(scheduleContext?.personalAccessExpiresAt || "") <= now) {
        throw httpError(409, "A secure personal schedule link could not be prepared for this SMS.");
      }
      const intent = {
        intentId, churchId: action.churchId, teamId: action.teamId, scheduleId: action.scheduleId,
        operationId: action.actionId, scheduleChangeOperationId: action.actionId,
        intentType: "schedule_change", channel: "sms", sourceType: "team_schedule", sourceId: action.scheduleId,
        sourceVersion: String(action.reviewedScheduleRevision || ""), memberId, recipientId: memberId,
        batchId: action.actionId, recipientType: scope.recipientType || "roster_member",
        idempotencyKey: hashValue(`${action.churchId}|schedule_change|${action.actionId}|${memberId}`),
        message: "Schedule update awaiting review", status: "ready", attemptCount: 0,
        deliveryAuthorization: action.deliveryAuthorization,
        scheduleChangeAuthorization: { actorUid: action.operatorUid, operationId: action.actionId,
          reviewId: action.reviewId, reviewFingerprint: action.reviewFingerprint,
          reviewToken: action.reviewToken, responseExpiresAt },
        scheduleChangeAssignments: scope.slots,
        createdByAutomation: false, createdAt: action.authorizedAt, updatedAt: action.authorizedAt,
      };
      const validated = await validateIntent(intent, { requireConsent: true, responseUrlOverride: responseUrl });
      if (validated.eligibilityStatus !== "enabled" || !validated.phoneNumber || !validated.message) {
        throw httpError(409, "A reviewed volunteer is no longer eligible for schedule update SMS.");
      }
      validated.availabilityAccessFingerprint = authorizationFingerprint;
      const approvalVersion = approvalVersionFor(intent, validated);
      const approvalSnapshot = {
        approvalVersion,
        sourceFingerprint: validated.sourceFingerprint,
        approvalBindingFingerprint: approvalBindingFingerprintFor(intent, validated, authorizationFingerprint, action.operatorUid),
        phoneHash: hashValue(validated.phoneNumber),
        phoneNumberSnapshot: validated.phoneNumber,
        phoneLast4: validated.phoneNumber.slice(-4),
        availabilityAccessFingerprint: authorizationFingerprint,
        segmentCount: measureSmsMessage(validated.message).segmentCount,
        responseUrl,
        reviewedAt: action.authorizedAt,
        expiresAt: now + NOTIFICATION_PREVIEW_TTL_MS,
      };
      const coverageRows = scheduleAssignmentCoverageRows({ churchId: action.churchId, scheduleId: action.scheduleId,
        memberId, recipientEmail: memberId, coverageRecipient: memberId, slots: scope.slots, hashValue,
        collections: COLLECTIONS, db: { collection: () => ({ doc: () => ({}) }) }, schedule: validated.schedule });
      const scheduleChangeAssignments = scope.slots.map((slot, index) => ({ ...slot,
        assignmentGeneration: slot.assignmentGeneration || coverageRows[index]?.assignmentGeneration || "",
        assignmentCreatedAt: slot.assignmentCreatedAt || coverageRows[index]?.assignmentCreatedAt || "" }));
      const assignedIntent = { ...intent, message: validated.message, approvalSnapshot,
        scheduleChangeAssignments,
        assignmentCoverage: coverageRows.map((row, index) => ({
          id: row.id, deliveryKey: row.deliveryKey,
          occurrenceId: scheduleChangeAssignments[index].occurrenceId,
          logicalOccurrenceId: scheduleChangeAssignments[index].logicalOccurrenceId,
          cellKey: scheduleChangeAssignments[index].cellKey, positionId: scheduleChangeAssignments[index].positionId,
          assignmentStatus: scheduleChangeAssignments[index].assignmentStatus, purpose: scheduleChangeAssignments[index].purpose,
          ...(scheduleChangeAssignments[index].assignmentGeneration ? {
            assignmentGeneration: scheduleChangeAssignments[index].assignmentGeneration,
            assignmentCreatedAt: scheduleChangeAssignments[index].assignmentCreatedAt || "" } : {}),
        })) };
      intents.push(assignedIntent);
      approvedRecipients.push({ memberId, memberName: scope.memberName || "Volunteer", intentId,
        approvalVersion, message: validated.message, status: "ready",
        segmentCount: approvalSnapshot.segmentCount, phoneLast4: approvalSnapshot.phoneLast4 });
    }
    const batch = { batchId: action.actionId, churchId: action.churchId, teamId: action.teamId,
      scheduleId: action.scheduleId, sourceType: "team_schedule", intentType: "schedule_change", event: "change",
      selectedMemberIds: action.recipientScopes.map((scope) => scope.memberId),
      intentIds: intents.map((intent) => intent.intentId), recipients: approvedRecipients,
      status: "approved", createdAt: action.authorizedAt, createdByUid: action.operatorUid,
      updatedAt: action.authorizedAt, dispatchPriorityAt: now,
      approval: { actorUid: action.operatorUid, approvedAt: action.authorizedAt,
        recipients: approvedRecipients }, approvedByUid: action.operatorUid,
      approvedAt: action.authorizedAt };
    batch.reviewVersion = notificationBatchReviewVersion(hashValue, batch);
    batch.approval.reviewVersion = batch.reviewVersion;
    if (!scheduleChangeDurableDocumentFitsLimit(batch) || intents.some((intent) => !scheduleChangeDurableDocumentFitsLimit(intent))) {
      throw httpError(413, "This reviewed text scope is too large to store safely. Select a smaller recipient or assignment scope and prepare a new review.");
    }
    return { batch, intents };
  };

  const readAutomaticScheduleSmsAuthorization = async ({
    churchId, teamId, scheduleId, actionId, claimToken, authorization, now = () => new Date(),
    requireServerGate = false, read = getDoc, transaction = null,
  }) => {
    const [action, defaults, override, schedule, team, church, member, config] = await Promise.all([
      read(COLLECTIONS.teamSchedulingActions, actionId),
      read(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId })),
      read(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId, teamId })),
      read(COLLECTIONS.teamSchedules, scheduleId),
      read(COLLECTIONS.teams, teamId),
      read(COLLECTIONS.churches, churchId),
      authorization?.memberId ? read(COLLECTIONS.teamRosterMembers, authorization.memberId) : Promise.resolve(null),
      read(COLLECTIONS.churchMessagingConfigs, churchId),
    ]);
    const stale = (reason, reasonCode = "obsolete_authorization") => ({ eligible: false, reason, reasonCode });
    if (!action || action.churchId !== churchId || action.teamId !== teamId || action.scheduleId !== scheduleId ||
        action.actionType !== "published_schedule_assignment_notification" || action.state !== "claimed" ||
        !claimToken || action.claimToken !== claimToken || Date.parse(action.claimExpiresAt || "") <= now().getTime()) {
      return stale("The published schedule notification claim is no longer current.", "stale_claim");
    }
    if (!action.publicationEventId || !action.publicationTransitionAt || action.cancelRequestedAt) {
      return stale("This publication is no longer eligible for automatic SMS.", "obsolete_publication");
    }
    if (!church || church.archivedAt || church.status && church.status !== "active" ||
        !team || team.churchId !== churchId || team.archivedAt ||
        !schedule || schedule.churchId !== churchId || schedule.teamId !== teamId || schedule.archivedAt || schedule.published === false ||
        publishedScheduleAssignmentSnapshotHash(schedule, hashValue) !== action.assignmentSnapshotHash) {
      return stale("The published schedule or assignment coverage changed before SMS dispatch.", "obsolete_schedule");
    }
    if (!defaults || defaults.availabilityAutomationEnabled !== true ||
        defaults.availabilityAutomationActivatedAt !== action.availabilityAutomationActivationBoundaryAt ||
        defaults.automaticSmsDeliveryEnabled !== true ||
        defaults.automaticSmsDeliveryActivatedAt !== authorization?.activationBoundaryAt ||
        (defaults.automaticSmsDeliveryAuthorizedAt || defaults.automaticSmsDeliveryActivatedAt) !== authorization?.authorizedAt ||
        defaults.automaticSmsDeliveryAuthorizedBy !== authorization?.authorizedBy ||
        Number(defaults.automaticSmsDeliveryAuthorizationRevision || 0) !== Number(authorization?.authorizationRevision ?? -1) ||
        Number(defaults.publishedScheduleNotificationChannelRevision || 0) !== Number(authorization?.channelSettingsRevision ?? -1) ||
        Number(override?.revision || 0) !== Number(authorization?.teamSettingsRevision ?? -1) ||
        resolvePublishedScheduleNotificationChannel({ defaults, override }) !== authorization?.effectiveChannel ||
        !publishedScheduleNotificationChannelIncludes(resolvePublishedScheduleNotificationChannel({ defaults, override }), "sms") ||
        action.notificationChannels?.sms !== true ||
        action.smsAuthorization?.authorizedBy !== authorization?.authorizedBy ||
        action.smsAuthorization?.authorizedAt !== authorization?.authorizedAt ||
        action.smsAuthorization?.activationBoundaryAt !== authorization?.activationBoundaryAt ||
        Number(action.smsAuthorization?.authorizationRevision || 0) !== Number(authorization?.authorizationRevision ?? -1) ||
        action.smsAuthorization?.publicationEventId !== authorization?.publicationEventId ||
        Number(action.notificationSettingsRevision?.channel || 0) !== Number(authorization?.channelSettingsRevision ?? -1)) {
      return stale("Automatic SMS authorization or the selected schedule notification channel changed.", "obsolete_authorization");
    }
    const preliminary = resolveSmsMemberEligibility({ member, churchId, consent: null });
    const consent = authorization?.memberId && preliminary.phoneNumber
      ? await read(COLLECTIONS.smsConsents, smsConsentIdForChurchPhone(churchId, preliminary.phoneNumber))
      : null;
    const linkedAccount = authorization?.memberId && member?.userId ? await Promise.all([
      read(COLLECTIONS.memberships, `${churchId}_${member.userId}`),
      read(COLLECTIONS.users, member.userId),
    ]) : [null, null];
    const [membership, user] = linkedAccount;
    const preferences = normalizeNotificationPreferences(membership?.notifications).scheduleAssignments;
    const uniquePhone = authorization?.memberId && preliminary.phoneNumber && member
      ? await isUniqueSmsMemberPhone({ churchId, memberId: member.memberId || authorization?.memberId,
          phoneNumber: preliminary.phoneNumber, transaction })
      : true;
    if ((authorization?.memberId && (!member || member.churchId !== churchId || member.archivedAt ||
        (member.status && ["inactive", "archived"].includes(member.status)) ||
        !Array.isArray(team.memberIds) || !team.memberIds.includes(member.memberId || authorization?.memberId) ||
        (member.teamMemberships?.[teamId] && (member.teamMemberships[teamId].active === false ||
          member.teamMemberships[teamId].status === "inactive")) ||
        (member.userId && (!membership || membership.status !== "active" || !user || user.disabled === true || user.disabledAt || user.archivedAt ||
          !isNotificationEnabled("scheduleAssignments", preferences))) ||
        destinationFingerprintFor(preliminary.phoneNumber) !== authorization?.destinationFingerprint ||
        !uniquePhone ||
        !resolveSmsMemberEligibility({ member, churchId, consent }).eligible))) {
      return stale("The current volunteer contact, SMS consent, or church messaging configuration is no longer eligible.", "recipient_ineligible");
    }
    if (requireServerGate && (!normalizeChurchMessagingConfig(config, churchId) ||
        !isSmsConfigurationReady(normalizeChurchMessagingConfig(config, churchId), { requireManualEnabled: false }))) {
      return stale("The current church messaging configuration is not ready for automatic schedule SMS.", "configuration_unavailable");
    }
    if (requireServerGate && (!automaticSmsDeliveryEnabled || !isScheduleBulkDispatchReady())) {
      return stale(!automaticSmsDeliveryEnabled
        ? "The SCHEDULING_AUTOMATION_SMS_ENABLED server gate is off."
        : scheduleSmsDispatchConfig.readinessMessage || "Background SMS dispatch is not ready on this server.",
      "configuration_unavailable");
    }
    return { eligible: true, action, defaults, override, schedule, team, church };
  };

  const readAutomaticAvailabilitySmsAuthorization = async ({
    churchId, teamId, cycleId, formId, recipientId, actionId, claimToken, authorization, purpose,
    now = () => new Date(), requireServerGate = false, read = getDoc, transaction = null,
  }) => {
    const [action, defaults, override, cycle, form, recipient, member, team, church, config] = await Promise.all([
      read(COLLECTIONS.teamSchedulingActions, actionId),
      read(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId })),
      read(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId, teamId })),
      read(COLLECTIONS.teamSchedulingCycles, cycleId),
      read(COLLECTIONS.teamIntakeForms, formId),
      read(COLLECTIONS.teamIntakeRecipients, recipientId),
      read(COLLECTIONS.teamRosterMembers, authorization?.memberId),
      read(COLLECTIONS.teams, teamId),
      read(COLLECTIONS.churches, churchId),
      read(COLLECTIONS.churchMessagingConfigs, churchId),
    ]);
    const stale = (reason, reasonCode = "obsolete_authorization") => ({ eligible: false, reason, reasonCode });
    const field = purpose === "availability_follow_up"
      ? "availabilityFollowUpNotificationChannel" : "availabilityRequestNotificationChannel";
    const channelRevision = `${field}Revision`;
    const settings = authorization?.settingsRevision || {};
    const claimExpiresAt = Date.parse(action?.claimExpiresAt || "");
    if (!action || action.churchId !== churchId || action.teamId !== teamId || action.cycleId !== cycleId ||
        action.actionType !== (purpose === "availability_follow_up" ? "availability_follow_up" : "availability_email_delivery") ||
        action.state !== "claimed" || action.claimToken !== claimToken || !claimToken ||
        !Number.isFinite(claimExpiresAt) || claimExpiresAt <= now().getTime() || action.cancelRequestedAt) {
      return stale("The availability SMS action claim is no longer current.", "stale_claim");
    }
    const deadlineAt = Date.parse(cycle?.deadlines?.availabilityResponse?.dueAt || "");
    const activationBoundaryAt = defaults?.automaticSmsDeliveryActivatedAt || "";
    const activationAt = Date.parse(activationBoundaryAt);
    const actionDueAt = Date.parse(action?.dueAt || "");
    const effectiveChannel = resolveAvailabilityNotificationChannel({ defaults, override, purpose });
    if (!church || church.archivedAt || (church.status && church.status !== "active") ||
        !team || team.churchId !== churchId || team.archivedAt ||
        !cycle || cycle.churchId !== churchId || cycle.teamId !== teamId || !cycle.automationEnabled ||
        (Array.isArray(cycle.availabilityFormIds) && cycle.availabilityFormIds.length > 0 && !cycle.availabilityFormIds.includes(formId)) ||
        !form || form.churchId !== churchId || form.archivedAt || !form.active || form.purpose !== "team_availability" ||
        (form.schedulingCycleId && form.schedulingCycleId !== cycleId) ||
        (action.relatedFormId && action.relatedFormId !== formId) ||
        !recipient || recipient.churchId !== churchId || recipient.formId !== formId || recipient.memberId !== authorization?.memberId ||
        recipient.revokedAt || recipient.respondedAt || !member || member.churchId !== churchId || member.archivedAt ||
        (member.status && ["inactive", "archived"].includes(member.status))) {
      return stale("The availability form or recipient is no longer eligible.", "recipient_ineligible");
    }
    if (!Number.isFinite(deadlineAt) || deadlineAt <= now().getTime() ||
        !Number.isFinite(activationAt) || !Number.isFinite(actionDueAt) || actionDueAt > now().getTime() ||
        defaults.availabilityAutomationEnabled !== true || defaults.automaticSmsDeliveryEnabled !== true ||
        defaults.automaticSmsDeliveryActivatedAt !== authorization?.activationBoundaryAt ||
        actionDueAt < activationAt ||
        (defaults.automaticSmsDeliveryAuthorizedAt || defaults.automaticSmsDeliveryActivatedAt) !== authorization?.authorizedAt ||
        defaults.automaticSmsDeliveryAuthorizedBy !== authorization?.authorizedBy ||
        Number(defaults.automaticSmsDeliveryAuthorizationRevision || 0) !== Number(authorization?.authorizationRevision ?? -1) ||
        Number(defaults.revision || 0) !== Number(settings.church ?? -1) ||
        Number(override?.revision || 0) !== Number(settings.team ?? -1) ||
        Number(defaults[channelRevision] || 0) !== Number(settings.channel ?? -1) ||
        Number(override?.[channelRevision] || 0) !== Number(settings.teamChannel ?? 0) ||
        effectiveChannel !== authorization?.effectiveChannel || !publishedScheduleNotificationChannelIncludes(effectiveChannel, "sms") ||
        authorization?.purpose !== purpose || authorization?.cycleId !== cycleId || authorization?.formId !== formId ||
        authorization?.recipientId !== recipientId || action.relatedFormId !== formId) {
      return stale("Automatic SMS authorization or availability channel settings changed.", "obsolete_authorization");
    }
    try {
      if (!(await isAvailabilityRecipientInFormScope({ churchId, formId, recipientId, memberId: member.memberId }))) {
        return stale("The volunteer is no longer in the availability form team scope.", "recipient_ineligible");
      }
    } catch {
      return stale("The availability form or recipient is no longer eligible.", "recipient_ineligible");
    }
    const preliminary = resolveSmsMemberEligibility({ member, churchId, consent: null });
    const consent = preliminary.phoneNumber
      ? await read(COLLECTIONS.smsConsents, smsConsentIdForChurchPhone(churchId, preliminary.phoneNumber)) : null;
    const uniquePhone = preliminary.phoneNumber
      ? await isUniqueSmsMemberPhone({ churchId, memberId: member.memberId || authorization.memberId,
          phoneNumber: preliminary.phoneNumber, transaction }) : false;
    const [membership, user] = member.userId ? await Promise.all([
      read(COLLECTIONS.memberships, `${churchId}_${member.userId}`), read(COLLECTIONS.users, member.userId),
    ]) : [null, null];
    const preferenceCategory = "availabilityRequests";
    const preferences = normalizeNotificationPreferences(membership?.notifications)[preferenceCategory];
    const eligibility = resolveSmsMemberEligibility({ member, churchId, consent });
    if (!eligibility.eligible || !uniquePhone || destinationFingerprintFor(eligibility.phoneNumber) !== authorization?.destinationFingerprint ||
        (member.userId && (!membership || membership.status !== "active" || !user || user.disabled === true || user.disabledAt || user.archivedAt ||
          !isNotificationEnabled(preferenceCategory, preferences)))) {
      return stale("Current mobile, consent, preference, or shared-number eligibility changed.", "recipient_ineligible");
    }
    if (requireServerGate && (!isSmsConfigurationReady(normalizeChurchMessagingConfig(config, churchId), { requireManualEnabled: false }) ||
        !automaticSmsDeliveryEnabled || !isScheduleBulkDispatchReady())) {
      return stale(!automaticSmsDeliveryEnabled ? "The SCHEDULING_AUTOMATION_SMS_ENABLED server gate is off."
        : !isSmsConfigurationReady(normalizeChurchMessagingConfig(config, churchId), { requireManualEnabled: false })
          ? "Church SMS messaging is not ready for automatic availability SMS."
          : scheduleSmsDispatchConfig.readinessMessage || "Background SMS dispatch is not ready on this server.",
      "configuration_unavailable");
    }
    return { eligible: true, action, defaults, override, cycle, form, recipient, member, team, church, config, consent };
  };

  const readAutomaticAssignmentSmsAuthorization = async ({
    churchId, teamId, scheduleId, actionId, claimToken, authorization,
    now = () => new Date(), requireServerGate = false, read = getDoc, transaction = null,
  }) => {
    const [action, defaults, override, schedule, team, church, member, config] = await Promise.all([
      read(COLLECTIONS.teamSchedulingActions, actionId),
      read(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId })),
      read(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId, teamId })),
      read(COLLECTIONS.teamSchedules, scheduleId),
      read(COLLECTIONS.teams, teamId),
      read(COLLECTIONS.churches, churchId),
      read(COLLECTIONS.teamRosterMembers, authorization?.memberId),
      read(COLLECTIONS.churchMessagingConfigs, churchId),
    ]);
    const stale = (reason, reasonCode = "obsolete_authorization") => ({ eligible: false, reason, reasonCode });
    const purpose = authorization?.purpose;
    const confirmation = purpose === "assignment_confirmation_follow_up";
    const actionType = confirmation ? purpose : "upcoming_service_reminder";
    const defaultsChannelRevisionField = confirmation
      ? "assignmentConfirmationFollowUpNotificationChannelRevision" : "upcomingServiceReminderNotificationChannelRevision";
    const channel = resolveAssignmentNotificationChannel({ defaults, override, purpose: actionType });
    const dueAt = Date.parse(action?.dueAt || "");
    const deadlineAt = Date.parse(authorization?.deliveryDeadlineAt || action?.deliveryDeadlineAt || "");
    const claimExpiresAt = Date.parse(action?.claimExpiresAt || "");
    if (!action || action.churchId !== churchId || action.teamId !== teamId || action.scheduleId !== scheduleId ||
        action.actionType !== actionType || action.state !== "claimed" || !claimToken || action.claimToken !== claimToken ||
        !Number.isFinite(claimExpiresAt) || claimExpiresAt <= now().getTime() || action.cancelRequestedAt) {
      return stale("The scheduling SMS action claim is no longer current.", "stale_claim");
    }
    if (!church || church.archivedAt || (church.status && church.status !== "active") ||
        !team || team.churchId !== churchId || team.archivedAt ||
        !schedule || schedule.churchId !== churchId || schedule.teamId !== teamId || schedule.archivedAt ||
        schedule.published !== true || schedule.publishedAt !== action.publicationAt) {
      return stale("The schedule is no longer actively published for this team.", "obsolete_schedule");
    }
    if (!defaults || defaults.availabilityAutomationEnabled !== true ||
        defaults.automaticSmsDeliveryEnabled !== true || !defaults.automaticSmsDeliveryAuthorizedBy ||
        defaults.automaticSmsDeliveryActivatedAt !== authorization.activationBoundaryAt ||
        (defaults.automaticSmsDeliveryAuthorizedAt || defaults.automaticSmsDeliveryActivatedAt) !== authorization.authorizedAt ||
        defaults.automaticSmsDeliveryAuthorizedBy !== authorization.authorizedBy ||
        Number(defaults.automaticSmsDeliveryAuthorizationRevision || 0) !== Number(authorization.authorizationRevision ?? -1) ||
        Number(defaults[defaultsChannelRevisionField] || 0) !== Number(authorization.channelSettingsRevision ?? -1) ||
        Number(override?.[defaultsChannelRevisionField] || 0) !== Number(authorization.teamChannelSettingsRevision || 0) ||
        Number(defaults.revision || 0) !== Number(authorization.churchSettingsRevision ?? -1) ||
        Number(override?.revision || 0) !== Number(authorization.teamSettingsRevision ?? -1) ||
        Number(action.defaultsRevision || 0) !== Number(authorization.churchSettingsRevision ?? -1) ||
        Number(action.teamOverrideRevision || 0) !== Number(authorization.teamSettingsRevision ?? -1) ||
        Number(action.automaticSmsAuthorizationRevision || 0) !== Number(authorization.authorizationRevision ?? -1) ||
        action.automaticSmsActivationBoundaryAt !== authorization.activationBoundaryAt ||
        !publishedScheduleNotificationChannelIncludes(channel, "sms") || action.selectedChannels?.sms !== true ||
        (confirmation && defaults.automaticAssignmentConfirmationFollowUpsEnabled !== true) ||
        (!confirmation && defaults.automaticUpcomingServiceRemindersEnabled !== true) ||
        (confirmation && (override?.automaticAssignmentConfirmationFollowUpsMode || "inherit") === "disabled") ||
        (!confirmation && (override?.automaticUpcomingServiceRemindersMode || "inherit") === "disabled")) {
      return stale("Automatic SMS authorization or assignment notification channel settings changed.");
    }
    if (!Number.isFinite(dueAt) || dueAt > now().getTime() ||
        (Number.isFinite(deadlineAt) && deadlineAt <= now().getTime()) ||
        !Number.isFinite(Date.parse(authorization.activationBoundaryAt || "")) ||
        Date.parse(schedule.publishedAt || "") < Date.parse(authorization.activationBoundaryAt || "")) {
      return stale("The scheduling SMS is outside its authorized delivery window.", "expired");
    }
    const coverage = Array.isArray(authorization.assignmentCoverage) ? authorization.assignmentCoverage : [];
    if (!coverage.length || coverage.length > 400) return stale("The assignment SMS coverage exceeds the safe limit.", "review_required");
    const memberId = String(authorization.memberId || "");
    if (confirmation) {
      const receipts = Array.isArray(action.initialReceipts) && action.initialReceipts.length
        ? action.initialReceipts.slice(0, 4)
        : [{ intentId: action.initialIntentId, channel: "email", providerMessageId: action.initialProviderMessageId,
            acceptedAt: action.initialAcceptedAt }];
      const sourceRows = Array.isArray(action.initialAssignmentCoverage) ? action.initialAssignmentCoverage : [];
      if (!receipts.length || !sourceRows.length || sourceRows.length > 400) {
        return stale("Reliable accepted initial assignment evidence is unavailable.", "review_required");
      }
      const acceptedSources = await Promise.all(receipts.map(async (receipt) => {
        const intent = await read(COLLECTIONS.notificationIntents, receipt.intentId);
        const expectedType = receipt.channel === "sms" ? "schedule_initial_notification" : "schedule_assignment_email_notification";
        if (!intent || intent.status !== "sent" || intent.channel !== receipt.channel || intent.intentType !== expectedType ||
            intent.churchId !== churchId || intent.teamId !== teamId || (intent.scheduleId || intent.sourceId) !== scheduleId ||
            (intent.recipientId || intent.memberId) !== memberId || intent.providerMessageId !== receipt.providerMessageId ||
            Date.parse(intent.providerAcceptedAt || intent.sentAt || "") !== Date.parse(receipt.acceptedAt || "")) return null;
        return intent;
      }));
      for (const slot of coverage) {
        const source = sourceRows.find((row) => row.occurrenceId === slot.occurrenceId && row.cellKey === slot.cellKey);
        const reliableReceipt = acceptedSources.some((intent) => (intent?.assignmentCoverage || []).some((row) =>
          row?.id === source?.id && row?.occurrenceId === slot.occurrenceId && row?.cellKey === slot.cellKey));
        if (!source?.id || !reliableReceipt) return stale("Initial assignment acceptance no longer covers every follow-up position.", "obsolete_schedule");
      }
    }
    const occurrences = new Map((schedule.occurrences || []).map((row) => [row?.occurrenceId, row]));
    const positionIds = [...new Set(coverage.map((row) => String(row?.positionId || "")).filter(Boolean))];
    const positions = await Promise.all(positionIds.map((id) => read(COLLECTIONS.teamPositions, id)));
    const positionById = new Map(positionIds.map((id, index) => [id, positions[index]]));
    const currentCoverage = [];
    for (const saved of coverage) {
      const occurrence = occurrences.get(saved?.occurrenceId);
      const cell = schedule.assignments?.[saved?.occurrenceId]?.[saved?.cellKey];
      const identity = occurrence && resolveOccurrenceIdentity(occurrence, church.serviceTimeZone || "UTC");
      const response = readAssignmentResponse(schedule.responses?.[saved?.occurrenceId]?.[saved?.cellKey], memberId).response;
      const startsAt = Date.parse(occurrence?.startsAt || "");
      const position = positionById.get(String(saved?.positionId || ""));
      const allowedResponse = confirmation ? response === "pending" : ["pending", "accepted"].includes(response);
      const createdAt = String(schedule.primaryAssignmentCreatedAt?.[saved?.occurrenceId]?.[saved?.cellKey] || "");
      const generationMatches = saved.assignmentGeneration
        ? Boolean(createdAt && createdAt === saved.assignmentCreatedAt &&
          hashValue(JSON.stringify([memberId, createdAt])) === saved.assignmentGeneration)
        : !createdAt;
      if (!occurrence || identity?.logicalOccurrenceId !== saved.logicalOccurrenceId ||
          readAssignmentCellHolderId(cell) !== memberId || !allowedResponse || response !== saved.response ||
          !Number.isFinite(startsAt) || startsAt <= now().getTime() ||
          (Number.isFinite(deadlineAt) && startsAt < deadlineAt) || !generationMatches ||
          !position || position.churchId !== churchId || position.teamId !== teamId || position.archivedAt) {
        return stale("The volunteer assignment or response changed before SMS dispatch.", "obsolete_schedule");
      }
      currentCoverage.push({ ...saved, response });
    }
    const coverageKey = (rows) => JSON.stringify(rows.map((row) => [row.occurrenceId, row.logicalOccurrenceId,
      row.cellKey, row.positionId, row.assignmentGeneration || "", row.response]).sort((a, b) =>
      JSON.stringify(a).localeCompare(JSON.stringify(b))));
    if (coverageKey(currentCoverage) !== coverageKey(coverage)) {
      return stale("The assignment SMS coverage changed before dispatch.", "obsolete_schedule");
    }
    if (!confirmation) {
      const pending = currentCoverage.filter((row) => row.response === "pending");
      const relatedQuerySpecs = [
        { intentType: "schedule_assignment_email_notification", channel: "email", recipientField: "recipientId" },
        { intentType: "schedule_initial_notification", channel: "sms", recipientField: "memberId" },
        { intentType: "assignment_confirmation_follow_up", channel: "email", recipientField: "recipientId" },
        { intentType: "assignment_confirmation_follow_up", channel: "sms", recipientField: "memberId" },
      ];
      const assignmentDb = requireFirestore?.();
      if (!assignmentDb) return stale("Durable assignment notification history is unavailable.", "configuration_unavailable");
      const relatedQueries = relatedQuerySpecs.map(({ intentType, channel: sourceChannel, recipientField }) => assignmentDb.collection(COLLECTIONS.notificationIntents)
        .where("churchId", "==", churchId).where("sourceId", "==", scheduleId)
        .where("sourceType", "==", "team_schedule").where(recipientField, "==", memberId)
        .where("intentType", "==", intentType).where("channel", "==", sourceChannel).limit(101));
      const relatedSnapshots = await Promise.all(relatedQueries.map((query) =>
        transaction ? transaction.get(query) : query.get()));
      if (relatedSnapshots.reduce((total, snapshot) => total + snapshot.size, 0) > 100) {
        return stale("Related assignment notification evidence exceeds the bounded reminder read.", "review_required");
      }
      const relatedAccepted = [];
      for (let queryIndex = 0; queryIndex < relatedSnapshots.length; queryIndex += 1) {
        const snapshot = relatedSnapshots[queryIndex];
        const { intentType: expectedType, channel: expectedChannel, recipientField } = relatedQuerySpecs[queryIndex];
        for (const document of snapshot.docs) {
          const intent = document.data();
          if (intent.status !== "sent" || intent.churchId !== churchId || intent.sourceId !== scheduleId ||
              intent.teamId !== teamId || intent.sourceType !== "team_schedule" || intent.intentType !== expectedType ||
              intent.channel !== expectedChannel || intent[recipientField] !== memberId) continue;
          const acceptedAt = intent.providerAcceptedAt || intent.sentAt || "";
          if (!Number.isFinite(Date.parse(acceptedAt))) continue;
          for (const row of intent.assignmentCoverage || []) {
            relatedAccepted.push({ occurrenceId: String(row?.occurrenceId || row?.coverageOccurrenceId || ""),
              cellKey: String(row?.cellKey || ""), assignmentGeneration: String(row?.assignmentGeneration || ""),
              assignmentCreatedAt: String(row?.assignmentCreatedAt || ""), acceptedAt });
          }
        }
      }
      for (const slot of pending) {
        if (!relatedAccepted.some((row) => row.occurrenceId === slot.occurrenceId && row.cellKey === slot.cellKey &&
            row.assignmentGeneration === String(slot.assignmentGeneration || "") &&
            row.assignmentCreatedAt === String(slot.assignmentCreatedAt || ""))) {
          return stale("A pending assignment no longer has reliable accepted initial notification coverage.", "obsolete_schedule");
        }
      }
      let spacingRetryAt = "";
      let spacingSuppressed = false;
      for (const slot of currentCoverage) {
        const acceptedAt = relatedAccepted.filter((row) => row.occurrenceId === slot.occurrenceId && row.cellKey === slot.cellKey &&
          row.assignmentGeneration === String(slot.assignmentGeneration || "") &&
          row.assignmentCreatedAt === String(slot.assignmentCreatedAt || ""))
          .map((row) => row.acceptedAt).sort((left, right) => Date.parse(right) - Date.parse(left))[0];
        const occurrence = occurrences.get(slot.occurrenceId);
        const spacing = evaluateUpcomingServiceReminderSpacing({ acceptedAt, now: now(),
          serviceStartAt: occurrence?.startsAt, minimumSpacingMs: 24 * 60 * 60 * 1000 });
        if (spacing.retryAt && (!spacingRetryAt || Date.parse(spacing.retryAt) > Date.parse(spacingRetryAt))) {
          spacingRetryAt = spacing.retryAt;
        }
        spacingSuppressed ||= spacing.suppressed;
      }
      if (Number.isFinite(deadlineAt) && spacingRetryAt && Date.parse(spacingRetryAt) >= deadlineAt) {
        return stale("Related assignment notification spacing extends beyond the reminder delivery deadline.", "expired");
      }
      if (spacingRetryAt) return { eligible: false, waitingForSpacing: true, retryAt: spacingRetryAt,
        reason: "A related automatic assignment notification was accepted within the last 24 hours.",
        reasonCode: "spacing_deferred" };
      if (spacingSuppressed) return stale("The service is within 24 hours and a related automatic assignment notification was sent recently.",
        "spacing_suppressed");
    }
    const preliminary = resolveSmsMemberEligibility({ member, churchId, consent: null });
    const consent = preliminary.phoneNumber
      ? await read(COLLECTIONS.smsConsents, smsConsentIdForChurchPhone(churchId, preliminary.phoneNumber)) : null;
    const eligibility = resolveSmsMemberEligibility({ member, churchId, consent });
    const uniquePhone = member && preliminary.phoneNumber
      ? await isUniqueSmsMemberPhone({ churchId, memberId, phoneNumber: preliminary.phoneNumber, transaction }) : false;
    const [membership, user] = member?.userId ? await Promise.all([
      read(COLLECTIONS.memberships, `${churchId}_${member.userId}`), read(COLLECTIONS.users, member.userId),
    ]) : [null, null];
    if (!member || member.churchId !== churchId || member.archivedAt ||
        ["inactive", "archived"].includes(member.status) || !Array.isArray(team.memberIds) || !team.memberIds.includes(memberId) ||
        (member.teamMemberships?.[teamId] && (member.teamMemberships[teamId].active === false ||
          member.teamMemberships[teamId].status === "inactive")) || !eligibility.eligible || !uniquePhone ||
        destinationFingerprintFor(eligibility.phoneNumber) !== authorization.destinationFingerprint ||
        (member.userId && (!membership || membership.status !== "active" || !user || user.disabled === true ||
          user.disabledAt || user.archivedAt || !isNotificationEnabled("scheduleAssignments",
            normalizeNotificationPreferences(membership.notifications).scheduleAssignments)))) {
      return stale("The current volunteer contact, consent, preference, or shared-phone eligibility changed.", "recipient_ineligible");
    }
    if (requireServerGate && (!isSmsConfigurationReady(normalizeChurchMessagingConfig(config, churchId), { requireManualEnabled: false }) ||
        !automaticSmsDeliveryEnabled || !isScheduleBulkDispatchReady())) {
      return stale(!automaticSmsDeliveryEnabled ? "The SCHEDULING_AUTOMATION_SMS_ENABLED server gate is off."
        : !isSmsConfigurationReady(normalizeChurchMessagingConfig(config, churchId), { requireManualEnabled: false })
          ? "Church SMS messaging is not ready for automatic assignment SMS."
          : scheduleSmsDispatchConfig.readinessMessage || "Background SMS dispatch is not ready on this server.",
      "configuration_unavailable");
    }
    return { eligible: true, action, defaults, override, schedule, team, church, member, config, consent, coverage: currentCoverage };
  };

  const reviewedIntentProjection = (reviewed, { scoped = false } = {}) => ({
    ...safeIntentProjection(reviewed.intent, {
      approvalVersion: reviewed.approvalVersion,
      segmentCount: measureSmsMessage(reviewed.validated.message).segmentCount,
      phoneNumberSnapshot: scoped ? "" : reviewed.validated.phoneNumber || "",
      maskedPhoneNumber: reviewed.validated.phoneNumber ? `••• ••• ${reviewed.validated.phoneNumber.slice(-4)}` : "",
      previewEligible: reviewed.eligible,
      previewError: reviewed.eligible ? "" : "This volunteer is not currently eligible for SMS.",
    }),
    message: scoped ? redactPersonalizedLinks(reviewed.validated.message) : redactVolunteerSecrets(reviewed.validated.message),
  });

  const safeIntentProjection = (intent, extra = {}) => {
    const messagePreview = redactVolunteerSecrets(normalize(intent.message))
      .replace(/(?:https?:\/\/[^\s]+)?\/a\/[^\s?#]+/gi, "/a/[secure link]")
      .replace(/(?:https?:\/\/[^\s]+)?\/(?:schedule-response|teams\/intake)\/[^\s?#]+/gi, "/[secure link]");
    return {
      intentId: intent.intentId,
      churchId: intent.churchId,
      intentType: intent.intentType,
      sourceType: intent.sourceType,
      sourceId: intent.sourceId,
      sourceVersion: intent.sourceVersion || "",
      memberId: intent.memberId,
      formId: intent.formId || "",
      recipientId: intent.recipientId || "",
      batchId: intent.batchId || "",
      reminderRound: intent.reminderRound || 0,
      occurrenceId: intent.occurrenceId || "",
      cellKey: intent.cellKey || "",
      status: intent.status,
      channel: intent.channel || "sms",
      attemptId: intent.attemptId || "",
      createdAt: intent.createdAt,
      updatedAt: intent.updatedAt,
      sentAt: intent.sentAt || "",
      replacementResolvedAt: intent.replacementResolvedAt || "",
      replacementState: intent.replacementState || (intent.replacementResolvedAt ? "canceled" : "preparation"),
      replacementStateReason: intent.replacementStateReason || "",
      replacementResponse: intent.replacementResponse || "",
      replacementRespondedAt: intent.replacementRespondedAt || "",
      replacementExpiresAt: intent.expiresAt || "",
      vacancyGeneration: intent.vacancyGeneration || "",
      invitationAttempt: Math.max(0, Number(intent.invitationAttempt || 0)),
      messagePreview: messagePreview,
      operationId: intent.operationId || "",
      suppressionReason: intent.suppressionReason || "",
      reviewReason: intent.reviewReason || "",
      failureClassification: intent.failureClassification || "",
      providerAcceptedAt: intent.providerAcceptedAt || "",
      ...(intent.preparationEligibility ? { preparationEligibility: intent.preparationEligibility } : {}),
      ...extra,
    };
  };

  const saveEventIntents = async ({ churchId, schedule, entries, intentType }) => {
    if (automaticSendsDisabled !== true) {
      throw new Error("Automatic notifications are disabled by the server.");
    }
    const church = await getDoc(COLLECTIONS.churches, churchId);
    const now = nowIso();
    const saved = [];
    for (const entry of entries || []) {
      const occurrence = (schedule.occurrences || []).find((item) => item?.occurrenceId === entry.occurrenceId);
      const memberId = normalize(entry.memberId);
      if (!memberId || !occurrence) continue;
      const member = await getDoc(COLLECTIONS.teamRosterMembers, memberId);
      if (!member || member.churchId !== churchId || member.archivedAt) continue;
      const eventVersion = intentType === "assignment_notification" ? "" : normalize(schedule.updatedAt);
      const key = `${intentType}|${schedule.scheduleId}|${entry.occurrenceId}|${entry.cellKey}|${memberId}|${eventVersion}`;
      const responseContext = await resolveScheduleNotificationContext({
        churchId, sourceId: schedule.scheduleId, memberId, occurrenceId: entry.occurrenceId,
        cellKey: entry.cellKey, intentType,
      }) || {};
      const currentSchedule = responseContext.schedule || schedule;
      const currentOccurrence = (currentSchedule.occurrences || []).find((item) => item?.occurrenceId === entry.occurrenceId) || occurrence;
      const intent = createNotificationIntent({
        churchId, intentType, sourceType: "team_schedule", sourceId: schedule.scheduleId,
        sourceVersion: eventVersion, memberId, occurrenceId: entry.occurrenceId,
        cellKey: entry.cellKey, idempotencyKey: key,
        message: messageFor({ intentType, church: responseContext.church || church, schedule: currentSchedule, occurrence: currentOccurrence, ...responseContext }), now,
      });
      const id = intentIdFor(hashValue, churchId, key);
      const existing = await getDoc(COLLECTIONS.notificationIntents, id);
      if (!existing) {
        const created = await mutateIntent(churchId, id, (current) => current ? null : { intentId: id, ...intent });
        saved.push(created);
      }
    }
    return saved;
  };

  // The bounded history page is for display, not proof that no invitation is
  // active. Resolve the current owner through each declined cell's exact claim.
  const currentReplacementClaimIntents = async ({ churchId, scheduleId, schedule }) => {
    const declinedCells = [];
    Object.entries(schedule?.assignments || {}).forEach(([occurrenceId, row]) => {
      Object.entries(row || {}).forEach(([cellKey, cell]) => {
        const holderId = readAssignmentCellHolderId(cell);
        const response = readAssignmentResponse(schedule?.responses?.[occurrenceId]?.[cellKey], holderId);
        if (holderId && response.response === "declined") declinedCells.push({ occurrenceId, cellKey });
      });
    });
    const db = requireFirestore();
    const current = [];
    for (const { occurrenceId, cellKey } of declinedCells) {
      const claimId = replacementVacancyClaimId({ churchId, scheduleId, occurrenceId, cellKey, hashValue });
      const reconcile = async (transaction = null) => {
        const scheduleRef = db?.collection(COLLECTIONS.teamSchedules).doc(scheduleId);
        const claimRef = db?.collection(COLLECTIONS.notificationBatches).doc(claimId);
        const scheduleSnapshot = transaction ? await transaction.get(scheduleRef) : null;
        const claimSnapshot = transaction ? await transaction.get(claimRef) : null;
        const latestSchedule = transaction
          ? scheduleSnapshot?.exists ? { scheduleId, ...scheduleSnapshot.data() } : null
          : await getDoc(COLLECTIONS.teamSchedules, scheduleId);
        const claim = transaction
          ? claimSnapshot?.exists ? claimSnapshot.data() : null
          : await getDoc(COLLECTIONS.notificationBatches, claimId);
        if (!claim || claim.releasedAt || claim.status === "released" || !claim.intentId) return null;
        const intentRef = db?.collection(COLLECTIONS.notificationIntents).doc(claim.intentId);
        const intentSnapshot = transaction ? await transaction.get(intentRef) : null;
        const intent = transaction
          ? intentSnapshot?.exists ? { intentId: intentSnapshot.id, ...intentSnapshot.data() } : null
          : await getDoc(COLLECTIONS.notificationIntents, claim.intentId);
        const occurrence = (latestSchedule?.occurrences || []).find((item) => item?.occurrenceId === occurrenceId);
        const generation = replacementVacancyGeneration({ schedule: latestSchedule, occurrenceId, cellKey, hashValue });
        const now = Date.now();
        const tokenExpiry = Date.parse(intent?.expiresAt || "");
        const serviceStart = Date.parse(occurrence?.startsAt || "");
        const expired = (Number.isFinite(tokenExpiry) && tokenExpiry <= now) ||
          (Number.isFinite(serviceStart) && serviceStart <= now);
        const currentHolder = readAssignmentCellHolderId(latestSchedule?.assignments?.[occurrenceId]?.[cellKey]);
        const response = readAssignmentResponse(latestSchedule?.responses?.[occurrenceId]?.[cellKey], currentHolder);
        const ownerGeneration = claim.vacancyGeneration || intent?.vacancyGeneration || "";
        const staleLegacyOwner = !ownerGeneration && intent && (
          intent.originalMemberId !== currentHolder ||
          (Date.parse(intent.createdAt || "") < Date.parse(response.respondedAt || ""))
        );
        const obsolete = !latestSchedule || latestSchedule.archivedAt || latestSchedule.published === false ||
          !generation || response.response !== "declined" || (ownerGeneration && ownerGeneration !== generation) || staleLegacyOwner;
        const resolvedState = expired ? "expired" : "obsolete";
        if (!intent || expired || obsolete || RESOLVED_REPLACEMENT_STATES.has(intent.replacementState)) {
          const timestamp = nowIso();
          if (transaction) {
            if (intent) transaction.set(intentRef, {
              replacementState: RESOLVED_REPLACEMENT_STATES.has(intent.replacementState) ? intent.replacementState : resolvedState,
              replacementStateReason: expired ? "invitation_expired" : "vacancy_no_longer_current",
              replacementResolvedAt: intent.replacementResolvedAt || timestamp,
              updatedAt: timestamp,
            }, { merge: true });
            transaction.set(claimRef, { status: "released", releasedAt: timestamp }, { merge: true });
          } else {
            if (intent) await setDoc(COLLECTIONS.notificationIntents, claim.intentId, {
              replacementState: RESOLVED_REPLACEMENT_STATES.has(intent.replacementState) ? intent.replacementState : resolvedState,
              replacementStateReason: expired ? "invitation_expired" : "vacancy_no_longer_current",
              replacementResolvedAt: intent.replacementResolvedAt || timestamp,
              updatedAt: timestamp,
            }, { merge: true });
            await setDoc(COLLECTIONS.notificationBatches, claimId, { status: "released", releasedAt: timestamp }, { merge: true });
          }
          return intent ? { ...intent, replacementState: RESOLVED_REPLACEMENT_STATES.has(intent.replacementState) ? intent.replacementState : resolvedState,
            replacementResolvedAt: intent.replacementResolvedAt || timestamp } : null;
        }
        if (!intent.vacancyGeneration || !claim.vacancyGeneration) {
          const timestamp = nowIso();
          if (transaction) {
            transaction.set(intentRef, { vacancyGeneration: generation, vacancyClaimId: claimId,
              originalDeclineRespondedAt: response.respondedAt || "", updatedAt: timestamp }, { merge: true });
            transaction.set(claimRef, { vacancyGeneration: generation, status: "active", expiresAt: 0 }, { merge: true });
          } else {
            await setDoc(COLLECTIONS.notificationIntents, claim.intentId, { vacancyGeneration: generation,
              vacancyClaimId: claimId, originalDeclineRespondedAt: response.respondedAt || "", updatedAt: timestamp }, { merge: true });
            await setDoc(COLLECTIONS.notificationBatches, claimId, { vacancyGeneration: generation,
              status: "active", expiresAt: 0 }, { merge: true });
          }
          return { ...intent, vacancyGeneration: generation, vacancyClaimId: claimId,
            originalDeclineRespondedAt: response.respondedAt || "" };
        }
        return intent;
      };
      let intent = db
        ? await db.runTransaction((transaction) => reconcile(transaction))
        : await runMemoryClaim(claimId, () => reconcile());
      if (intent && !RESOLVED_REPLACEMENT_STATES.has(intent.replacementState || "") && !intent.replacementResolvedAt) {
        try {
          await validateReplacementCandidate({
            churchId, scheduleId, occurrenceId, cellKey, memberId: intent.memberId,
            originalMemberId: intent.originalMemberId || "",
          });
        } catch (error) {
          if (![400, 404, 409].includes(Number(error?.statusCode))) throw error;
          const resolvedAt = nowIso();
          if (db) {
            intent = await db.runTransaction(async (transaction) => {
              const claimRef = db.collection(COLLECTIONS.notificationBatches).doc(claimId);
              const intentRef = db.collection(COLLECTIONS.notificationIntents).doc(intent.intentId);
              const [claimSnapshot, intentSnapshot] = await Promise.all([
                transaction.get(claimRef), transaction.get(intentRef),
              ]);
              const latestClaim = claimSnapshot.exists ? claimSnapshot.data() : null;
              const latestIntent = intentSnapshot.exists ? { intentId: intentSnapshot.id, ...intentSnapshot.data() } : null;
              if (!latestIntent || latestClaim?.intentId !== latestIntent.intentId ||
                  RESOLVED_REPLACEMENT_STATES.has(latestIntent.replacementState || "")) return latestIntent;
              const next = { ...latestIntent, replacementState: "obsolete",
                replacementStateReason: "candidate_no_longer_eligible", replacementResolvedAt: resolvedAt, updatedAt: resolvedAt };
              transaction.set(intentRef, { replacementState: next.replacementState,
                replacementStateReason: next.replacementStateReason,
                replacementResolvedAt: next.replacementResolvedAt, updatedAt: next.updatedAt }, { merge: true });
              transaction.set(claimRef, { status: "released", releasedAt: resolvedAt }, { merge: true });
              return next;
            });
          } else {
            const latestClaim = await getDoc(COLLECTIONS.notificationBatches, claimId);
            const latestIntent = await getDoc(COLLECTIONS.notificationIntents, intent.intentId);
            if (latestClaim?.intentId === intent.intentId && latestIntent && !RESOLVED_REPLACEMENT_STATES.has(latestIntent.replacementState || "")) {
              const patch = { replacementState: "obsolete", replacementStateReason: "candidate_no_longer_eligible",
                replacementResolvedAt: resolvedAt, updatedAt: resolvedAt };
              await setDoc(COLLECTIONS.notificationIntents, intent.intentId, patch, { merge: true });
              await setDoc(COLLECTIONS.notificationBatches, claimId, { status: "released", releasedAt: resolvedAt }, { merge: true });
              intent = { ...latestIntent, ...patch };
            }
          }
        }
      }
      if (intent?.intentType === "replacement_request" && intent.sourceId === scheduleId &&
          !current.some((item) => item.intentId === intent.intentId)) current.push(intent);
    }
    return current;
  };

  const listIntents = async (req, res) => {
    try {
      const churchId = normalize(req.params.churchId);
      const formId = normalize(req.query?.formId);
      const scheduleId = normalize(req.query?.scheduleId);
      const intentType = normalize(req.query?.intentType);
      const memberId = normalize(req.query?.memberId);
      const includeCoverage = ["true", "1"].includes(normalize(req.query?.includeCoverage).toLowerCase());
      const includeReplacementClaims = !["false", "0"].includes(normalize(req.query?.includeReplacementClaims).toLowerCase());
      if (formId && scheduleId) throw httpError(400, "Choose an intake form or schedule history view.");
      if (memberId && !scheduleId) throw httpError(400, "Choose a schedule before filtering a volunteer's message history.");
      if (intentType && (intentType !== "replacement_request" || !scheduleId)) {
        throw httpError(400, "Only schedule replacement invitation history can be filtered by type.");
      }
      const formAccess = formId ? await authorizeForm(req, churchId, formId) : null;
      let scheduleAccess = scheduleId ? await authorizeScheduleSource(req, churchId, scheduleId) : null;
      if (!formId && !scheduleId) await requireTeamsEdit(req, churchId);
      const filters = formId
        ? [{ field: "formId", value: formId }, { field: "channel", value: "sms" }]
        : scheduleId
          ? [
              { field: "sourceId", value: scheduleId },
              { field: "sourceType", value: "team_schedule" },
              ...(memberId ? [{ field: "memberId", value: memberId }] : []),
              ...(intentType ? [{ field: "intentType", value: intentType }] : []),
            ]
          : [{ field: "channel", value: "sms" }];
      const limit = Math.max(1, Math.min(100, Number.parseInt(req.query?.limit, 10) || 50));
      const cursor = normalize(req.query?.cursor);
      const page = await listIntentPage({ churchId, filters, limit, cursor });
      let intents = formId
        ? (page.intents || []).filter((intent) =>
            intent?.sourceType === "team_intake_recipient" &&
            intent.formId === formId &&
            intent.churchId === churchId,
          )
        : page.intents || [];
      if (scheduleAccess && includeReplacementClaims && !memberId && (!intentType || intentType === "replacement_request")) {
        const activeClaimOwners = await currentReplacementClaimIntents({
          churchId,
          scheduleId,
          schedule: scheduleAccess.schedule,
        });
        const known = new Set(intents.map((intent) => intent.intentId));
        intents = [...intents, ...activeClaimOwners.filter((intent) => !known.has(intent.intentId))];
      }
      if (memberId) intents = intents.filter((intent) => intent.memberId === memberId);
      if (formAccess?.scoped === true && formAccess.form?.purpose === "team_availability") {
        const inScope = [];
        for (const intent of intents) {
          if (await isAvailabilityRecipientInFormScope({
            churchId,
            formId,
            recipientId: intent.recipientId || intent.sourceId,
            memberId: intent.memberId,
          })) inScope.push(intent);
        }
        intents = inScope;
      }
      // Authorize every persisted row before loading attempt details or recovery.
      if (scheduleAccess) {
        scheduleAccess = await authorizeScheduleSource(req, churchId, scheduleId, intents.map((intent) => intent.cellKey));
      }
      const attemptByIntentId = await loadAttemptsForIntents(churchId, intents.filter((intent) => intent.channel !== "email"));
      const recipients = formId
        ? await listChurchDocs(COLLECTIONS.teamIntakeRecipients, churchId, [{ field: "formId", value: formId }], 1000)
        : [];
      const recipientById = new Map(recipients.map((recipient) => [recipient.recipientId || recipient.id, recipient]));
      const schedule = scheduleAccess?.schedule || null;
      const enriched = await Promise.all(intents.map(async (intent) => {
        let currentIntent = intent;
        if (intent.channel !== "email" && ((intent.status === "sending" && isStaleSending(intent)) || intent.status === "unknown")) {
          currentIntent = await markUnknownAfterInterruption(intent);
        }
        const attempt = currentIntent.channel === "email" ? null : currentIntent.attemptId
          ? await getDoc(COLLECTIONS.smsDeliveryAttempts, currentIntent.attemptId)
          : attemptByIntentId.get(currentIntent.intentId);
        const recipient = recipientById.get(currentIntent.recipientId);
        const response = schedule?.responses?.[currentIntent.occurrenceId]?.[currentIntent.cellKey || ""];
        const previewEligible = currentIntent.channel !== "email" && ["preview", "ready", "failed"].includes(currentIntent.status);
        return safeIntentProjection(currentIntent, {
          previewEligible,
          previewError: currentIntent.channel === "email"
            ? currentIntent.reviewReason || currentIntent.suppressionReason || ""
            : currentIntent.status === "unknown"
            ? "Provider outcome is uncertain. Review delivery history before taking further action."
            : previewEligible ? "Open the message preview to recheck eligibility and approve its current content." : "",
          ...(attempt ? { attemptStatus: attempt.status, attemptOutcome: attempt.outcome || "" } : {}),
          respondedAt: recipient?.respondedAt || (response && response.memberId === currentIntent.memberId ? response.respondedAt || response.respondedAtIso || (response.response ? "recorded" : "") : ""),
          responded: Boolean(recipient?.respondedAt || (response?.memberId === currentIntent.memberId && ["accepted", "declined"].includes(response.response))),
        });
      }));
      let publishedScheduleNotification = null;
      if (scheduleId && !memberId && scheduleAccess?.schedule) {
        const [defaults, override, messagingConfig] = await Promise.all([
          getDoc(COLLECTIONS.teamSchedulingAutomationSettings,
            schedulingSettingsIdFor({ churchId })),
          getDoc(COLLECTIONS.teamSchedulingAutomationSettings,
            schedulingSettingsIdFor({ churchId, teamId: scheduleAccess.schedule.teamId })),
          getDoc(COLLECTIONS.churchMessagingConfigs, churchId),
        ]);
        const actionId = hashValue(`${churchId}|published_schedule_assignment_email|${scheduleId}`);
        const action = await getDoc(COLLECTIONS.teamSchedulingActions, actionId);
        const reviewedAt = nowIso();
        const publicationAuthorization = resolvePublishedScheduleNotificationAuthorization({
          defaults, override, at: reviewedAt,
        });
        const { effectiveChannel } = publicationAuthorization;
        const emailActive = publicationAuthorization.email;
        const smsActive = publicationAuthorization.sms;
        const active = emailActive || smsActive;
        const hasPublicationAction = action?.churchId === churchId && action?.scheduleId === scheduleId;
        const messagingStatus = normalizeChurchMessagingConfig(messagingConfig, churchId);
        const followUpActive = defaults?.availabilityAutomationEnabled === true &&
          defaults?.availabilityEmailDeliveryEnabled === true &&
          defaults?.automaticAssignmentConfirmationFollowUpsEnabled === true &&
          (override?.automaticAssignmentConfirmationFollowUpsMode || "inherit") !== "disabled";
        const followUpDelayDays = override?.automaticAssignmentConfirmationFollowUpsMode === "customize"
          ? Number(override.automaticAssignmentConfirmationFollowUpAfterDays || 3)
          : Number(defaults?.settings?.assignmentConfirmationFollowUpAfterDays || 3);
        const actionQuery = requireFirestore()?.collection(COLLECTIONS.teamSchedulingActions)
          .where("churchId", "==", churchId).where("scheduleId", "==", scheduleId)
          .where("actionType", "==", "assignment_confirmation_follow_up").limit(501);
        const followUpActionSnapshot = actionQuery ? await actionQuery.get() : null;
        const followUpActions = (followUpActionSnapshot?.docs || []).map((doc) => ({ actionId: doc.id, ...doc.data() }));
        const unansweredAssignments = new Map();
        const queuedAssignments = new Map();
        let acceptedAssignmentCount = 0;
        let suppressedAssignmentCount = 0;
        let reviewAssignmentCount = 0;
        const reviewAssignments = new Map();
        const queuedRecipients = new Set();
        const acceptedRecipients = new Set();
        const suppressedRecipients = new Set();
        const reviewRecipients = new Set();
        let nextEligibleAt = "";
        for (const followUpAction of followUpActions.slice(0, 500)) {
          const memberId = followUpAction.recipientId || "";
          const sourceCoverage = Array.isArray(followUpAction.initialAssignmentCoverage)
            ? followUpAction.initialAssignmentCoverage : [];
          for (const coverage of sourceCoverage) {
            const key = `${memberId}|${coverage.occurrenceId}|${coverage.cellKey}`;
            const cell = scheduleAccess.schedule.assignments?.[coverage.occurrenceId]?.[coverage.cellKey];
            const occurrence = (scheduleAccess.schedule.occurrences || []).find((row) => row?.occurrenceId === coverage.occurrenceId);
            const startsAt = Date.parse(occurrence?.startsAt || "");
            const response = readAssignmentResponse(scheduleAccess.schedule.responses?.[coverage.occurrenceId]?.[coverage.cellKey], memberId).response;
            if (readAssignmentCellHolderId(cell) !== memberId || !Number.isFinite(startsAt) || startsAt <= Date.now() || response !== "pending") continue;
            unansweredAssignments.set(key, memberId);
            if (followUpActive && ["pending", "claimed", "retryable_failure"].includes(followUpAction.state)) {
              queuedAssignments.set(key, memberId);
              queuedRecipients.add(memberId);
            }
          }
          if (followUpActive && ["pending", "claimed", "retryable_failure"].includes(followUpAction.state) &&
              Date.parse(followUpAction.dueAt || "") > Date.now() &&
              (!nextEligibleAt || Date.parse(followUpAction.dueAt) < Date.parse(nextEligibleAt))) {
            nextEligibleAt = followUpAction.dueAt;
          }
          if (followUpAction.state === "completed" && Number(followUpAction.result?.acceptedCount || 0) > 0) {
            acceptedRecipients.add(memberId);
            acceptedAssignmentCount += Number(followUpAction.result?.acceptedAssignmentCount || 0);
          } else if (["skipped", "canceled"].includes(followUpAction.state)) {
            suppressedRecipients.add(memberId);
            suppressedAssignmentCount += Number(followUpAction.result?.suppressedAssignmentCount ||
              followUpAction.initialAssignmentCoverage?.length || 0);
          } else if (followUpAction.state === "review_required") {
            reviewRecipients.add(memberId);
            reviewAssignmentCount += Number(followUpAction.result?.assignmentCount ||
              followUpAction.initialAssignmentCoverage?.length || 0);
            for (const coverage of followUpAction.initialAssignmentCoverage || []) {
              reviewAssignments.set(`${memberId}|${coverage.occurrenceId}|${coverage.cellKey}`, memberId);
            }
          }
        }
        const distinctRecipients = (map) => new Set(map.values()).size;
        const followUpSummary = {
          enabled: followUpActive,
          eligibleAfterDays: followUpDelayDays,
          unansweredRecipientCount: distinctRecipients(unansweredAssignments),
          unansweredAssignmentCount: unansweredAssignments.size,
          queuedRecipientCount: queuedRecipients.size,
          queuedAssignmentCount: queuedAssignments.size,
          acceptedRecipientCount: acceptedRecipients.size,
          acceptedAssignmentCount,
          suppressedRecipientCount: suppressedRecipients.size,
          suppressedAssignmentCount,
          reviewRecipientCount: reviewRecipients.size,
          reviewAssignmentCount: Math.max(reviewAssignmentCount, reviewAssignments.size),
          ...(nextEligibleAt ? { nextEligibleAt } : {}),
          ...(followUpActionSnapshot?.size > 500 ? { reviewRequired: true } : {}),
        };
        publishedScheduleNotification = {
          enabled: active,
          channels: action?.churchId === churchId && action?.scheduleId === scheduleId
            ? { email: action.notificationChannels?.email !== false, sms: action.notificationChannels?.sms === true }
            : { email: emailActive, sms: smsActive },
          effectiveChannel,
          effectiveChannelSource: publicationAuthorization.source,
          emailServerGateEnabled: automaticEmailDeliveryEnabled,
          emailProviderReady: automaticEmailProviderReady,
          smsAuthorizationEnabled: defaults?.automaticSmsDeliveryEnabled === true,
          smsServerGateEnabled: automaticSmsDeliveryEnabled && isScheduleBulkDispatchReady(),
          smsMessagingReady: Boolean(messagingStatus && isSmsConfigurationReady(messagingStatus, { requireManualEnabled: false })),
          smsMessagingReadinessMessage: messagingStatus && isSmsConfigurationReady(messagingStatus, { requireManualEnabled: false })
            ? "" : smsConfigurationReadinessMessage(messagingStatus, { requireManualEnabled: false }),
          published: scheduleAccess.schedule.published !== false,
          publicationReviewRevision: {
            churchId,
            teamId: scheduleAccess.schedule.teamId,
            scheduleId,
            scheduleUpdatedAt: String(scheduleAccess.schedule.updatedAt || ""),
            churchSettingsRevision: Number(defaults?.revision || 0),
            teamSettingsRevision: Number(override?.revision || 0),
            channelSettingsRevision: Number(defaults?.publishedScheduleNotificationChannelRevision || 0),
            smsAuthorizationRevision: Number(defaults?.automaticSmsDeliveryAuthorizationRevision || 0),
            messagingConfigRevision: Number(messagingConfig?.revision || 0),
            reviewedAt,
            hasExistingAction: hasPublicationAction,
            configuredChannels: {
              email: publishedScheduleNotificationChannelIncludes(effectiveChannel, "email"),
              sms: publishedScheduleNotificationChannelIncludes(effectiveChannel, "sms"),
            },
            willQueueChannels: hasPublicationAction ? { email: false, sms: false }
              : { email: emailActive, sms: smsActive },
          },
          actionState: action?.churchId === churchId && action?.scheduleId === scheduleId
            ? action.state || "pending" : "",
          lastError: action?.lastError || "",
          result: action?.result || null,
          cancelRequestedAt: action?.cancelRequestedAt || "",
          confirmationFollowUps: followUpSummary,
        };
      }
      let scheduleCoverage = null;
      if (includeCoverage && scheduleId && !intentType && !memberId && scheduleAccess?.schedule) {
        try {
          scheduleCoverage = await loadScheduleCommunicationCoverage(churchId, scheduleAccess.schedule);
        } catch {
          scheduleCoverage = { complete: false, reason: "unavailable", issuesComplete: false,
            issuesReason: "unavailable", rows: [] };
        }
      }
      return res.json({ success: true, intents: enriched, nextCursor: page.nextCursor, limit,
        ...(scheduleCoverage ? { scheduleCoverage } : {}),
        ...(publishedScheduleNotification ? { publishedScheduleNotification } : {}) });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false, errorMessage: safeErrorMessage(error, "Could not load message previews."), ...(error?.code === "AUTH_CSRF_MISMATCH" ? { code: error.code } : {}) });
    }
  };

  const listMessageHistory = async (req, res) => {
    try {
      const churchId = normalize(req.params.churchId);
      await authorizeMessagingHistory(req, churchId);
      const limit = Math.max(1, Math.min(100, Number.parseInt(req.query?.limit, 10) || 50));
      const page = await listIntentPage({ churchId, filters: [{ field: "channel", value: "sms" }], limit, cursor: normalize(req.query?.cursor) });
      const authorized = [];
      for (const intent of page.intents || []) {
        try {
          await authorizeIntent(req, churchId, intent);
          if (intent.intentType === "custom_message" &&
              ["preparing", "prepared", "abandoned"].includes((await getDoc(COLLECTIONS.notificationBatches, intent.batchId))?.status)) continue;
          authorized.push(intent);
        } catch (error) {
          if (![403, 404].includes(error.statusCode)) throw error;
        }
      }
      const seenIntentIds = new Set(authorized.map((intent) => intent.intentId));
      for (const batchId of new Set(authorized.map((intent) => intent.batchId).filter(Boolean))) {
        const batchIntents = await queryDocs(COLLECTIONS.notificationIntents, [
          { field: "churchId", value: churchId }, { field: "batchId", value: batchId },
        ], { limit: 500 });
        for (const intent of batchIntents) {
          const id = intent.intentId || intent.id;
          if (seenIntentIds.has(id)) continue;
          try {
            await authorizeIntent(req, churchId, intent);
            authorized.push({ intentId: id, ...intent });
            seenIntentIds.add(id);
          } catch (error) {
            if (![403, 404].includes(error.statusCode)) throw error;
          }
        }
      }
      const recoveredAuthorized = await Promise.all(authorized.map(async (intent) => {
        if (intent.intentType !== "custom_message" || !intent.batchId) return intent;
        const batch = await getDoc(COLLECTIONS.notificationBatches, intent.batchId);
        if (!batch || batch.churchId !== churchId || batch.intentType !== "custom_message") return intent;
        return recoverCustomIntentForRead(batch, intent);
      }));
      authorized.splice(0, authorized.length, ...recoveredAuthorized);
      for (const batchId of new Set(authorized
        .filter((intent) => intent.intentType === "custom_message")
        .map((intent) => intent.batchId).filter(Boolean))) {
        const batch = await getDoc(COLLECTIONS.notificationBatches, batchId);
        if (batch?.churchId === churchId && batch.intentType === "custom_message") {
          await recoverStaleCustomBatchStatus(batch);
        }
      }
      const attempts = await loadAttemptsForIntents(churchId, authorized);
      const groups = new Map();
      for (const intent of authorized) {
        const groupId = intent.batchId || intent.intentId;
        if (!groups.has(groupId)) groups.set(groupId, {
          historyId: groupId, messageType: intent.intentType, createdAt: intent.createdAt,
          summary: intent.intentType === "custom_message" ? intent.message : safeIntentProjection(intent).messagePreview,
          recipients: [],
        });
        const group = groups.get(groupId);
        const member = await getDoc(COLLECTIONS.teamRosterMembers, intent.memberId);
        const attempt = attempts.get(intent.intentId);
        group.recipients.push({
          memberId: intent.memberId,
          memberName: member && member.churchId === churchId
            ? [member.firstName, member.lastName].filter(Boolean).join(" ") || "Volunteer" : "Volunteer",
          status: intent.status, deliveryStatus: attempt?.status || "",
          outcome: attempt?.outcome || "",
          failureMessage: attempt?.failureMessage ? redactPersonalizedLinks(String(attempt.failureMessage)).slice(0, 300) : "",
        });
      }
      const entries = [...groups.values()].map((group) => ({
        ...group, recipientCount: group.recipients.length,
        status: group.recipients.some((row) => row.status === "unknown" || row.outcome === "unknown") ? "unconfirmed"
          : group.recipients.some((row) => row.status === "failed" || ["failed", "undelivered"].includes(row.deliveryStatus)) ? "failed"
            : group.recipients.every((row) => row.deliveryStatus === "delivered") ? "delivered"
              : group.recipients.every((row) => row.status === "sent") ? "accepted"
                : group.recipients.some((row) => row.status === "sending") ? "sending" : "not_sent",
      }));
      return res.json({ success: true, entries, nextCursor: page.nextCursor });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false,
        errorMessage: safeErrorMessage(error, "Could not load message history.") });
    }
  };

  const getIntentPreview = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = normalize(req.params.churchId);
      const intent = await getDoc(COLLECTIONS.notificationIntents, normalize(req.params.intentId));
      if (!intent || intent.churchId !== churchId) throw httpError(404, "Message preview not found.");
      if (intent.channel === "email") throw httpError(409, "Email notifications do not use text message previews.");
      const access = await authorizeIntent(req, churchId, intent);
      const authorizationFingerprint = accessFingerprintFor(access);
      if (!["preview", "ready", "failed"].includes(intent.status)) throw httpError(409, "This message is no longer available for preview.");
      const reviewed = await prepareIntentReview(intent, { authorizationFingerprint });
      const current = reviewed.validated;
      const maskedPhoneNumber = current.phoneNumber ? `••• ••• ${current.phoneNumber.slice(-4)}` : "";
      return res.json({
        success: true,
        preview: {
          intentId: intent.intentId,
          intentType: intent.intentType,
          memberId: intent.memberId,
          approvalVersion: reviewed.approvalVersion,
          expiresAt: reviewed.intent.approvalSnapshot?.expiresAt || 0,
          eligible: reviewed.eligible,
          ...(!access.scoped ? { eligibilityStatus: current.eligibilityStatus } : {}),
          message: access.scoped ? redactPersonalizedLinks(current.message) : redactVolunteerSecrets(current.message),
          phoneNumberSnapshot: access.scoped ? maskedPhoneNumber : current.phoneNumber || "",
          characterCount: measureSmsMessage(current.message).characterCount,
          segmentCount: measureSmsMessage(current.message).segmentCount,
          maskedPhoneNumber,
        },
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false, errorMessage: safeErrorMessage(error, "Could not load this message preview."), ...(error?.code === "AUTH_CSRF_MISMATCH" ? { code: error.code } : {}) });
    }
  };

  const claimIntent = async ({ intentId, churchId, actorUid, attemptId, approvalVersion, authorizationFingerprint = "", allowExpiredReview = false, automaticContext = null }) => {
    const db = requireFirestore();
    const callbackToken = randomBytes(32).toString("hex");
    const claim = async (current, records = null, transaction = null) => {
      if (!current || current.churchId !== churchId) throw httpError(404, "Message preview not found.");
      if (["team_intake_recipient", "custom_message"].includes(current.sourceType) && current.batchId) {
        const batch = records && Object.hasOwn(records, "batch")
          ? records.batch
          : await getDoc(COLLECTIONS.notificationBatches, current.batchId);
        if (batch?.status === "abandoned") throw httpError(409, "This unsent review was discarded. Prepare a new message before sending.");
      }
      if (current.providerAcceptedAttemptId) throw httpError(409, "This message was already accepted by the provider.");
      if (current.status === "unknown" || current.status === "sending") throw httpError(409, "This send has an uncertain or active provider outcome. Review delivery history before retrying.");
      if (["sent", "suppressed"].includes(current.status)) throw httpError(409, "This message has already been handled.");
      const automaticRetryReady = ["automatic_availability", "automatic_scheduling"].includes(automaticContext?.kind) &&
        current.status === "retryable_failure" && Date.parse(current.automaticRetryAt || "") <= Date.now();
      if (current.status !== "preview" && current.status !== "ready" && current.status !== "failed" && !automaticRetryReady) {
        throw httpError(409, "This message is not ready to send.");
      }
      const automaticAuthorization = current.automaticAuthorization;
      if (automaticContext?.kind === "automatic_schedule" && (current.intentType !== "schedule_initial_notification" || current.sourceType !== "team_schedule" ||
          !automaticAuthorization || automaticAuthorization.actionId !== automaticContext.actionId ||
          automaticAuthorization.publicationEventId !== automaticContext.publicationEventId ||
          automaticAuthorization.payloadFingerprint !== automaticContext.payloadFingerprint ||
          automaticAuthorization.payloadFingerprint !== approvalVersion)) {
        throw httpError(409, "The automatic schedule SMS authorization or payload changed before dispatch.");
      }
      if (automaticContext?.kind === "automatic_availability" && (current.sourceType !== "team_intake_recipient" ||
          !["availability_request", "availability_reminder"].includes(current.intentType) ||
          !automaticAuthorization || automaticAuthorization.kind !== "automatic_availability" ||
          automaticAuthorization.actionId !== automaticContext.actionId ||
          automaticAuthorization.purpose !== automaticContext.purpose ||
          automaticAuthorization.cycleId !== automaticContext.cycleId ||
          automaticAuthorization.formId !== automaticContext.formId ||
          automaticAuthorization.recipientId !== current.recipientId ||
          automaticAuthorization.payloadFingerprint !== automaticContext.payloadFingerprint ||
          automaticAuthorization.payloadFingerprint !== approvalVersion)) {
        throw httpError(409, "The automatic availability SMS authorization or payload changed before dispatch.");
      }
      if (automaticContext?.kind === "automatic_scheduling" && (current.sourceType !== "team_schedule" ||
          !["assignment_confirmation_follow_up", "upcoming_service_reminder"].includes(current.intentType) ||
          !automaticAuthorization || automaticAuthorization.kind !== "automatic_scheduling" ||
          automaticAuthorization.actionId !== automaticContext.actionId ||
          automaticAuthorization.purpose !== automaticContext.purpose ||
          automaticAuthorization.payloadFingerprint !== automaticContext.payloadFingerprint ||
          automaticAuthorization.payloadFingerprint !== approvalVersion)) {
        throw httpError(409, "The automatic assignment SMS authorization or payload changed before dispatch.");
      }
      if (!automaticContext && (!current.approvalSnapshot || !approvalVersion || approvalVersion !== current.approvalSnapshot.approvalVersion)) {
        throw httpError(409, "This preview changed or expired. Review the current message and confirm again.");
      }
      let validated;
      try {
        validated = await validateIntent(current, { records,
          responseUrlOverride: automaticContext ? automaticAuthorization.responseUrl || "" : current.approvalSnapshot.responseUrl || "" });
      } catch (error) {
        return { invalidated: true, errorMessage: safeErrorMessage(error, "The recipient or source changed. Review a fresh message preview."),
          statusCode: error.statusCode || 409, scheduleChangeOutcome: error.scheduleChangeOutcome || "" };
      }
      validated.availabilityAccessFingerprint = authorizationFingerprint;
      if (automaticContext?.kind === "automatic_schedule") {
        const fingerprint = automaticScheduleSmsPayloadFingerprintFor({ churchId,
          teamId: automaticAuthorization.teamId, scheduleId: current.sourceId, memberId: current.memberId,
          message: validated.message, sourceFingerprint: validated.sourceFingerprint,
          destinationFingerprint: destinationFingerprintFor(validated.phoneNumber),
          assignmentSnapshotHash: automaticAuthorization.assignmentSnapshotHash });
        if (validated.message !== current.message || fingerprint !== automaticAuthorization.payloadFingerprint ||
            destinationFingerprintFor(validated.phoneNumber) !== automaticAuthorization.destinationFingerprint) {
          return { invalidated: true, errorMessage: "The recipient, phone number, schedule, consent, or SMS content changed before dispatch.", statusCode: 409 };
        }
      } else if (automaticContext?.kind === "automatic_availability") {
        const currentAuthorization = await readAutomaticAvailabilitySmsAuthorization({
          churchId, teamId: automaticAuthorization.teamId, cycleId: automaticAuthorization.cycleId,
          formId: automaticAuthorization.formId, recipientId: automaticAuthorization.recipientId,
          actionId: automaticAuthorization.actionId, claimToken: automaticContext.claimToken,
          authorization: automaticAuthorization, purpose: automaticAuthorization.purpose,
          now: automaticContext.now || (() => new Date()), transaction, requireServerGate: false,
          read: transaction ? async (collection, id) => {
            const snapshot = await transaction.get(requireFirestore().collection(collection).doc(id));
            return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
          } : getDoc,
        });
        const fingerprint = automaticAvailabilitySmsPayloadFingerprintFor({ churchId,
          teamId: automaticAuthorization.teamId, cycleId: automaticAuthorization.cycleId,
          formId: automaticAuthorization.formId, recipientId: automaticAuthorization.recipientId,
          purpose: automaticAuthorization.purpose, memberId: current.memberId,
          message: validated.message, sourceFingerprint: validated.sourceFingerprint,
          destinationFingerprint: destinationFingerprintFor(validated.phoneNumber) });
        if (!currentAuthorization.eligible || validated.message !== current.message ||
            fingerprint !== automaticAuthorization.payloadFingerprint ||
            destinationFingerprintFor(validated.phoneNumber) !== automaticAuthorization.destinationFingerprint) {
          return { invalidated: true,
            errorMessage: currentAuthorization.reason || "The recipient, phone number, consent, deadline, or SMS content changed before dispatch.",
            statusCode: 409 };
        }
      } else if (automaticContext?.kind === "automatic_scheduling") {
        const currentAuthorization = await readAutomaticAssignmentSmsAuthorization({
          churchId, teamId: automaticAuthorization.teamId, scheduleId: current.sourceId,
          actionId: automaticAuthorization.actionId, claimToken: automaticContext.claimToken,
          authorization: automaticAuthorization, now: automaticContext.now || (() => new Date()),
          transaction, requireServerGate: false,
          read: transaction ? async (collection, id) => {
            const snapshot = await transaction.get(requireFirestore().collection(collection).doc(id));
            return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
          } : getDoc,
        });
        const fingerprint = automaticAssignmentSmsPayloadFingerprintFor({
          churchId, teamId: automaticAuthorization.teamId, scheduleId: current.sourceId,
          memberId: current.memberId, purpose: automaticAuthorization.purpose,
          message: validated.message, destinationFingerprint: destinationFingerprintFor(validated.phoneNumber),
          assignmentCoverage: automaticAuthorization.assignmentCoverage, responseUrl: automaticAuthorization.responseUrl,
          sourceFingerprint: validated.sourceFingerprint,
        });
        if (!currentAuthorization.eligible || validated.message !== current.message ||
            fingerprint !== automaticAuthorization.payloadFingerprint ||
            destinationFingerprintFor(validated.phoneNumber) !== automaticAuthorization.destinationFingerprint) {
          return { invalidated: true,
            errorMessage: currentAuthorization.reason || "The assignment, volunteer contact, consent, deadline, or SMS content changed before dispatch.",
            statusCode: 409 };
        }
      } else if (!reviewStillMatches(current, validated, approvalVersion, authorizationFingerprint, { allowExpired: allowExpiredReview })) {
        return { invalidated: true, errorMessage: "The recipient, phone number, consent, source, or message changed. Review and confirm the current preview again.", statusCode: 409 };
      }
      if (!automaticContext && !actorUid) throw httpError(403, "Current operator authorization could not be confirmed.");
      const sendStartedAt = nowIso();
      const deliveryAuthorization = automaticContext ? {
        kind: "automatic",
        authorizedBy: automaticAuthorization.authorizedBy,
        authorizedAt: automaticAuthorization.authorizedAt,
        activationBoundaryAt: automaticAuthorization.activationBoundaryAt,
        settingsRevision: automaticAuthorization.settingsRevision,
        actionId: automaticAuthorization.actionId,
        ...(automaticAuthorization.publicationEventId ? { publicationEventId: automaticAuthorization.publicationEventId } : {}),
        purpose: automaticAuthorization.purpose || "schedule_initial_notification",
        ...(automaticAuthorization.cycleId ? { cycleId: automaticAuthorization.cycleId } : {}),
        ...(automaticAuthorization.formId ? { formId: automaticAuthorization.formId } : {}),
        ...(automaticAuthorization.recipientId ? { recipientId: automaticAuthorization.recipientId } : {}),
      } : {
        kind: "manual",
        actorUid,
        authorizedAt: sendStartedAt,
        action: "notification_intent_sms",
      };
      const next = {
        ...current, status: "sending", outcome: "", attemptId,
        ...(automaticContext ? {
          automaticRetryCount: Number(current.automaticRetryCount || 0) + 1,
          automaticRetryWindowStartedAt: current.automaticRetryWindowStartedAt || sendStartedAt,
          automaticRetryAt: null,
        } : {}),
        ...(automaticContext ? {} : { approvedByUid: actorUid, approvedAt: sendStartedAt }),
        sendStartedAt, deliveryAuthorization, updatedAt: sendStartedAt,
      };
      return { next, validated, deliveryAuthorization };
    };
    if (db) {
      const result = await db.runTransaction(async (transaction) => {
        const intentRef = db.collection(COLLECTIONS.notificationIntents).doc(intentId);
        const snapshot = await transaction.get(intentRef);
        const current = snapshot.exists ? { intentId: snapshot.id, ...snapshot.data() } : null;
        if (!current || current.churchId !== churchId) throw httpError(404, "Message preview not found.");
        const isIntake = current.sourceType === "team_intake_recipient";
        const isCustom = current.sourceType === "custom_message";
        const replacementClaimId = current.intentType === "replacement_request"
          ? current.vacancyClaimId || replacementVacancyClaimId({
              churchId, scheduleId: current.sourceId, occurrenceId: current.occurrenceId,
              cellKey: current.cellKey, hashValue,
            })
          : "";
        const scheduleRef = isIntake || isCustom ? null : db.collection(COLLECTIONS.teamSchedules).doc(current.sourceId);
        const formRef = isIntake ? db.collection(COLLECTIONS.teamIntakeForms).doc(current.formId) : null;
        const recipientRef = isIntake ? db.collection(COLLECTIONS.teamIntakeRecipients).doc(current.recipientId || current.sourceId) : null;
        const batchRef = (isIntake || isCustom) && current.batchId ? db.collection(COLLECTIONS.notificationBatches).doc(current.batchId) : null;
        const availabilityFenceRef = isIntake && ["availability_request", "availability_reminder"].includes(current.intentType)
          ? db.collection(COLLECTIONS.notificationDeliveryFences || "notificationDeliveryFences").doc(
              availabilityDeliveryFenceIdFor({ hashValue, churchId, formId: current.formId,
                recipientId: current.recipientId, intentType: current.intentType })) : null;
        const replacementClaimRef = replacementClaimId
          ? db.collection(COLLECTIONS.notificationBatches).doc(replacementClaimId) : null;
        const memberRef = db.collection(COLLECTIONS.teamRosterMembers).doc(current.memberId);
        const churchRef = db.collection(COLLECTIONS.churches).doc(churchId);
        const configRef = db.collection(COLLECTIONS.churchMessagingConfigs).doc(churchId);
        const [scheduleSnap, formSnap, recipientSnap, batchSnap, replacementClaimSnap, memberSnap, churchSnap, configSnap, availabilityFenceSnap] = await Promise.all([
          scheduleRef ? transaction.get(scheduleRef) : Promise.resolve(null),
          formRef ? transaction.get(formRef) : Promise.resolve(null),
          recipientRef ? transaction.get(recipientRef) : Promise.resolve(null),
          batchRef ? transaction.get(batchRef) : Promise.resolve(null),
          replacementClaimRef ? transaction.get(replacementClaimRef) : Promise.resolve(null),
          transaction.get(memberRef), transaction.get(churchRef), transaction.get(configRef),
          availabilityFenceRef ? transaction.get(availabilityFenceRef) : Promise.resolve(null),
        ]);
        const schedule = scheduleSnap?.exists ? { scheduleId: scheduleSnap.id, ...scheduleSnap.data() } : null;
        const positionIds = current.intentType === "schedule_initial_notification"
          ? [...new Set(Object.values(schedule?.assignments || {}).flatMap((cells) =>
              Object.keys(cells || {}).map((cellKey) => String(cellKey).split("::")[0]).filter(Boolean),
            ))]
          : [];
        const positionSnapshots = await Promise.all(positionIds.map((positionId) =>
          transaction.get(db.collection(COLLECTIONS.teamPositions).doc(positionId)),
        ));
        const member = memberSnap.exists ? memberSnap.data() : null;
        const preliminary = resolveSmsMemberEligibility({ member, churchId, consent: null });
        const consentId = preliminary.phoneNumber ? smsConsentIdForChurchPhone(churchId, preliminary.phoneNumber) : null;
        const consentSnap = consentId
          ? await transaction.get(db.collection(COLLECTIONS.smsConsents).doc(consentId))
          : null;
        const records = {
          schedule,
          form: formSnap?.exists ? { formId: formSnap.id, ...formSnap.data() } : null,
          recipient: recipientSnap?.exists ? { recipientId: recipientSnap.id, ...recipientSnap.data() } : null,
          batch: batchSnap?.exists ? { batchId: batchSnap.id, ...batchSnap.data() } : null,
          replacementClaim: replacementClaimSnap?.exists ? replacementClaimSnap.data() : null,
          member,
          church: churchSnap.exists ? { churchId: churchSnap.id, ...churchSnap.data() } : null,
          config: configSnap.exists ? { churchId: configSnap.id, ...configSnap.data() } : null,
          consent: consentSnap?.exists ? { consentId, ...consentSnap.data() } : null,
          positions: positionSnapshots.map((snapshot, index) => snapshot.exists
            ? { positionId: positionIds[index], ...snapshot.data() }
            : null).filter(Boolean),
          serviceTimeZone: churchSnap.exists ? churchSnap.data()?.serviceTimeZone || "UTC" : "UTC",
          availabilityFence: availabilityFenceSnap?.exists ? availabilityFenceSnap.data() : null,
        };
        const fence = records.availabilityFence;
        if (fence && fence.intentId !== intentId && fence.status === "sending") {
          throw httpError(409, "A prior availability SMS has an active or uncertain provider outcome. Review message history before sending another.");
        }
        if (automaticContext?.kind === "automatic_availability" && fence && fence.intentId !== intentId && fence.status === "unknown") {
          throw httpError(409, "A prior availability SMS has an active or uncertain provider outcome. Review message history before sending another.");
        }
        if (automaticContext?.kind === "automatic_availability" && fence && fence.intentId !== intentId && fence.status === "accepted") {
          throw httpError(409, "This availability SMS purpose was already accepted for this recipient.");
        }
        const previousAttempt = current.attemptId ? await transaction.get(db.collection(COLLECTIONS.smsDeliveryAttempts).doc(current.attemptId)) : null;
        const priorAttempt = previousAttempt?.exists ? previousAttempt.data() : null;
        if (priorAttempt && (hasConfirmedSmsEvidence(priorAttempt) || priorAttempt.outcome === "unknown" ||
            (priorAttempt.providerCallStarted !== false && !["failed", "not_sent"].includes(priorAttempt.outcome)))) {
          throw httpError(409, "This send has a confirmed or uncertain provider outcome.");
        }
        const result = await claim(current, records, transaction);
        if (result.invalidated) {
          if (current.intentType === "schedule_change" && current.assignmentCoverage?.length) {
            const scheduleChangeOutcome = result.scheduleChangeOutcome || "stale_review";
            const reservationOwnerOperationId = String(current.scheduleChangeOperationId || current.operationId || "");
            const reservationRows = scheduleAssignmentReservationRows({ churchId, scheduleId: current.sourceId,
              memberId: current.memberId, slots: current.assignmentCoverage, hashValue,
              collections: COLLECTIONS, db, schedule: records?.schedule });
            const reservationSnapshots = await Promise.all(reservationRows.map((row) => transaction.get(row.ref)));
            if (scheduleChangeOutcome !== "retryable") {
              const state = scheduleChangeOutcome === "already_addressed" ? "accepted"
                : ["permission_denied", "confirmed_ineligible"].includes(scheduleChangeOutcome) ? "suppressed" : "released";
              reservationSnapshots.forEach((snapshot, index) => {
                if (!snapshot.exists || snapshot.data().ownerOperationId !== reservationOwnerOperationId ||
                    snapshot.data().intentId !== reservationOwnerOperationId) return;
                transaction.set(reservationRows[index].ref, { state, expiresAt: null, updatedAt: nowIso() }, { merge: true });
              });
            }
            const status = scheduleChangeOutcome === "retryable" ? "ready"
              : scheduleChangeOutcome === "already_addressed" || ["permission_denied", "confirmed_ineligible"].includes(scheduleChangeOutcome)
                ? "suppressed" : "review_required";
            transaction.set(intentRef, { status, scheduleChangeOutcome,
              outcome: status === "suppressed" ? scheduleChangeOutcome : "",
              ...(scheduleChangeOutcome === "retryable" ? {} : { approvalSnapshot: null }), updatedAt: nowIso() }, { merge: true });
          } else {
            transaction.set(intentRef, { status: "preview", approvalSnapshot: null, updatedAt: nowIso() }, { merge: true });
          }
          return result;
        }
        const messageMeasure = measureSmsMessage(result.validated.message);
        const attempt = {
          callbackToken, providerAccountId: result.validated.config.twilioAccountSid || "",
          senderPhoneNumberSnapshot: result.validated.config.senderPhoneNumber || "",
          messagingServiceIdSnapshot: result.validated.config.messagingServiceId || "",
          attemptId, churchId, recipientType: "notification_intent", recipientId: current.recipientId || current.memberId,
          notificationIntentId: intentId, memberId: current.memberId, formId: current.formId || "",
          scheduleId: current.sourceType === "team_schedule" ? current.sourceId : "",
          occurrenceId: current.occurrenceId, cellKey: current.cellKey,
          batchId: current.batchId || "", reminderRound: current.reminderRound || 0,
          sourceId: current.sourceId, intentType: current.intentType,
          phoneNumberSnapshot: result.validated.phoneNumber, provider: result.validated.config.provider,
          purpose: current.intentType, messageCount: 1,
          messageCharacterCount: messageMeasure.characterCount, messageSegmentCount: messageMeasure.segmentCount,
          ...(current.automaticAuthorization?.kind === "automatic_scheduling"
            ? { assignmentCoverage: current.automaticAuthorization.assignmentCoverage,
                coverageEvent: current.automaticAuthorization.coverageEvent } : {}),
          ...(current.automaticAuthorization ? {
            actionId: current.automaticAuthorization.actionId,
            ...(current.automaticAuthorization.publicationEventId
              ? { publicationEventId: current.automaticAuthorization.publicationEventId } : {}),
            settingsRevision: current.automaticAuthorization.settingsRevision,
            activationBoundaryAt: current.automaticAuthorization.activationBoundaryAt,
            administratorAuthorization: { authorizedBy: current.automaticAuthorization.authorizedBy,
              authorizedAt: current.automaticAuthorization.authorizedAt },
          } : {}),
          status: "pending", providerCallStarted: false,
          createdAt: nowIso(), updatedAt: nowIso(),
        };
        transaction.set(intentRef, result.next, { merge: true });
        transaction.create(db.collection(COLLECTIONS.smsDeliveryAttempts).doc(attemptId), attempt);
        if (availabilityFenceRef) transaction.set(availabilityFenceRef, {
          churchId, formId: current.formId, recipientId: current.recipientId,
          intentType: current.intentType, intentId, attemptId, status: "sending", updatedAt: nowIso(),
        }, { merge: false });
        return { ...result, attempt };
      });
      if (result.invalidated) {
        const error = httpError(result.statusCode, result.errorMessage);
        if (result.scheduleChangeOutcome) error.scheduleChangeOutcome = result.scheduleChangeOutcome;
        throw error;
      }
      return result;
    }
    const fallbackClaim = () => withSmsDeliveryLock(getDoc, `${churchId}|${intentId}`, async () => {
      const current = await getDoc(COLLECTIONS.notificationIntents, intentId);
      const isAvailabilityIntent = current?.sourceType === "team_intake_recipient" &&
        ["availability_request", "availability_reminder"].includes(current.intentType);
      const fenceId = isAvailabilityIntent ? availabilityDeliveryFenceIdFor({ hashValue, churchId,
        formId: current.formId, recipientId: current.recipientId, intentType: current.intentType }) : "";
      const fence = fenceId ? await getDoc(COLLECTIONS.notificationDeliveryFences || "notificationDeliveryFences", fenceId) : null;
      if (fence && fence.intentId !== intentId && fence.status === "sending") {
        throw httpError(409, "A prior availability SMS has an active or uncertain provider outcome. Review message history before sending another.");
      }
      if (automaticContext?.kind === "automatic_availability" && fence && fence.intentId !== intentId && fence.status === "unknown") {
        throw httpError(409, "A prior availability SMS has an active or uncertain provider outcome. Review message history before sending another.");
      }
      if (automaticContext?.kind === "automatic_availability" && fence && fence.intentId !== intentId && fence.status === "accepted") {
        throw httpError(409, "This availability SMS purpose was already accepted for this recipient.");
      }
      const previousAttempt = current?.attemptId ? await getDoc(COLLECTIONS.smsDeliveryAttempts, current.attemptId) : null;
      if (previousAttempt && (hasConfirmedSmsEvidence(previousAttempt) || previousAttempt.outcome === "unknown" ||
          (previousAttempt.providerCallStarted !== false && !["failed", "not_sent"].includes(previousAttempt.outcome)))) {
        throw httpError(409, "This send has a confirmed or uncertain provider outcome.");
      }
      const result = await claim(current);
      if (result.invalidated) {
        await setDoc(COLLECTIONS.notificationIntents, intentId, { status: "preview", approvalSnapshot: null, updatedAt: nowIso() }, { merge: true });
        return result;
      }
      const messageMeasure = measureSmsMessage(result.validated.message);
      const attempt = {
        callbackToken, providerAccountId: result.validated.config.twilioAccountSid || "",
        senderPhoneNumberSnapshot: result.validated.config.senderPhoneNumber || "",
        messagingServiceIdSnapshot: result.validated.config.messagingServiceId || "",
        attemptId, churchId, recipientType: "notification_intent", recipientId: current.recipientId || current.memberId,
        notificationIntentId: intentId, memberId: current.memberId, formId: current.formId || "",
        scheduleId: current.sourceType === "team_schedule" ? current.sourceId : "",
        occurrenceId: current.occurrenceId, cellKey: current.cellKey,
        batchId: current.batchId || "", reminderRound: current.reminderRound || 0,
        sourceId: current.sourceId, intentType: current.intentType,
        phoneNumberSnapshot: result.validated.phoneNumber, provider: result.validated.config.provider,
        purpose: current.intentType, messageCount: 1,
        messageCharacterCount: messageMeasure.characterCount, messageSegmentCount: messageMeasure.segmentCount,
        ...(current.automaticAuthorization?.kind === "automatic_scheduling"
          ? { assignmentCoverage: current.automaticAuthorization.assignmentCoverage,
              coverageEvent: current.automaticAuthorization.coverageEvent } : {}),
        ...(current.automaticAuthorization ? {
          actionId: current.automaticAuthorization.actionId,
          ...(current.automaticAuthorization.publicationEventId
            ? { publicationEventId: current.automaticAuthorization.publicationEventId } : {}),
          settingsRevision: current.automaticAuthorization.settingsRevision,
          activationBoundaryAt: current.automaticAuthorization.activationBoundaryAt,
          administratorAuthorization: { authorizedBy: current.automaticAuthorization.authorizedBy,
            authorizedAt: current.automaticAuthorization.authorizedAt },
        } : {}),
        status: "pending", providerCallStarted: false,
        createdAt: nowIso(), updatedAt: nowIso(),
      };
      await setDoc(COLLECTIONS.notificationIntents, intentId, result.next, { merge: true });
      await setDoc(COLLECTIONS.smsDeliveryAttempts, attemptId, attempt, { merge: false });
      if (fenceId) await setDoc(COLLECTIONS.notificationDeliveryFences || "notificationDeliveryFences", fenceId, {
        churchId, formId: current.formId, recipientId: current.recipientId,
        intentType: current.intentType, intentId, attemptId, status: "sending", updatedAt: nowIso(),
      }, { merge: false });
      return { ...result, attempt };
    });
    const fallbackSeed = await getDoc(COLLECTIONS.notificationIntents, intentId);
    const result = fallbackSeed?.sourceType === "team_intake_recipient" &&
      ["availability_request", "availability_reminder"].includes(fallbackSeed.intentType)
      ? await runMemoryClaim(availabilityDeliveryFenceIdFor({ hashValue, churchId,
          formId: fallbackSeed.formId, recipientId: fallbackSeed.recipientId, intentType: fallbackSeed.intentType }), fallbackClaim)
      : await fallbackClaim();
    if (result.invalidated) {
      const error = httpError(result.statusCode, result.errorMessage);
      if (result.scheduleChangeOutcome) error.scheduleChangeOutcome = result.scheduleChangeOutcome;
      throw error;
    }
    return result;
  };

  const markProviderCallStarted = async ({ churchId, intentId, attemptId, approvalVersion,
    automaticContext = null, replacementDispatchPatch = {}, assignmentCoverage = [], assignmentTimeZone = "UTC",
    expectedSourceFingerprint = "", messageFingerprint = "", renderedMessage = "" }) => {
    const db = requireFirestore();
    let communicationContentSnapshot = null;
    const assertCurrentReplacementDispatch = async (intent, read) => {
      if (intent?.intentType !== "replacement_request") return;
      const claimId = intent.vacancyClaimId || replacementVacancyClaimId({
        churchId, scheduleId: intent.sourceId, occurrenceId: intent.occurrenceId,
        cellKey: intent.cellKey, hashValue,
      });
      const [claim, schedule] = await Promise.all([
        read(COLLECTIONS.notificationBatches, claimId),
        read(COLLECTIONS.teamSchedules, intent.sourceId),
      ]);
      const occurrence = (schedule?.occurrences || []).find((row) => row?.occurrenceId === intent.occurrenceId);
      const holderId = readAssignmentCellHolderId(schedule?.assignments?.[intent.occurrenceId]?.[intent.cellKey]);
      const response = readAssignmentResponse(schedule?.responses?.[intent.occurrenceId]?.[intent.cellKey], holderId);
      const generation = replacementVacancyGeneration({ schedule, occurrenceId: intent.occurrenceId,
        cellKey: intent.cellKey, hashValue });
      const expiry = Date.parse(replacementDispatchPatch.expiresAt || intent.expiresAt || "");
      const savedExpiry = Date.parse(intent.expiresAt || "");
      const serviceStartsAt = Date.parse(occurrence?.startsAt || "");
      if (intent.replacementResolvedAt || RESOLVED_REPLACEMENT_STATES.has(intent.replacementState) ||
          !schedule || schedule.churchId !== churchId || schedule.archivedAt || schedule.published === false ||
          !occurrence || !Number.isFinite(serviceStartsAt) || serviceStartsAt <= Date.now() ||
          !Number.isFinite(expiry) || expiry <= Date.now() || expiry > serviceStartsAt ||
          (Number.isFinite(savedExpiry) && savedExpiry !== expiry) ||
          holderId !== intent.originalMemberId || response.response !== "declined" || generation !== intent.vacancyGeneration ||
          !claim || claim.churchId !== churchId || claim.scheduleId !== intent.sourceId ||
          claim.occurrenceId !== intent.occurrenceId || claim.cellKey !== intent.cellKey ||
          claim.intentId !== intentId || claim.memberId !== intent.memberId ||
          claim.vacancyGeneration !== intent.vacancyGeneration || claim.status !== "active" || claim.releasedAt) {
        throw httpError(409, "This invitation or vacancy changed before contacting the provider. Review it again.");
      }
      return { schedule, occurrence };
    };
    const makeInitialSmsCommunicationContentSnapshot = ({ intent, schedule, coverage, positions, message }) => {
      if (intent?.intentType !== "schedule_initial_notification" || intent.channel !== "sms") return null;
      if (!String(message || "").includes("You're serving:")) return null;
      const occurrenceById = new Map((schedule?.occurrences || []).map((row) => [row?.occurrenceId, row]));
      const positionById = new Map((positions || []).map((position) => [position?.positionId || "", position]));
      return createScheduleCommunicationContentSnapshot({
        recipientId: intent.memberId,
        channel: "sms",
        purpose: "schedule_initial_notification",
        templateVersion: "schedule-initial-sms-v1",
        messageFingerprint: hashValue(String(message || "")),
        assignments: (coverage || []).map((row) => ({
          ...row,
          recipientId: intent.memberId,
          occurrence: occurrenceById.get(row.occurrenceId),
          position: positionById.get(row.positionId),
        })),
      });
    };
    const makeScheduleChangeSmsCommunicationContentSnapshot = ({ intent, message }) => {
      if (intent?.intentType !== "schedule_change" || intent.channel !== "sms") return null;
      return createScheduleCommunicationContentSnapshot({
        recipientId: intent.memberId,
        channel: "sms",
        purpose: "schedule_change",
        templateVersion: "schedule-change-review-v1",
        messageFingerprint: hashValue(String(message || "")),
        assignments: (intent.scheduleChangeAssignments || []).map((row) => ({ ...row,
          recipientId: intent.memberId })),
      });
    };
    const replacementCommunicationContentFor = async (intent, read) => {
      const checked = await assertCurrentReplacementDispatch(intent, read);
      const positionId = String(intent.cellKey || "").split("::")[0];
      const position = positionId ? await read(COLLECTIONS.teamPositions, positionId) : null;
      if (!checked || !position || position.churchId !== churchId || position.teamId !== checked.schedule.teamId || position.archivedAt) {
        throw httpError(409, "The invitation position changed before contacting the provider. Review it again.");
      }
      if (expectedSourceFingerprint) {
        const holderId = readAssignmentCellHolderId(checked.schedule.assignments?.[intent.occurrenceId]?.[intent.cellKey]);
        const sourceMaterial = {
          scheduleId: checked.schedule.scheduleId || intent.sourceId,
          published: Boolean(checked.schedule.sentAt),
          occurrenceId: checked.occurrence.occurrenceId,
          serviceName: checked.occurrence.name || "",
          startsAt: checked.occurrence.startsAt || "",
          cellKey: intent.cellKey,
          holderId,
          positionName: normalize(position.name || position.label),
          response: checked.schedule.responses?.[intent.occurrenceId]?.[intent.cellKey]?.response || "",
        };
        if (hashValue(JSON.stringify(sourceMaterial)) !== expectedSourceFingerprint) {
          throw httpError(409, "The invitation details changed before provider dispatch. Review the current invitation again.");
        }
      }
      return createScheduleCommunicationContentSnapshot({
        recipientId: intent.memberId,
        channel: "sms",
        purpose: "replacement_request",
        templateVersion: "replacement-invitation-sms-v1",
        messageFingerprint,
        assignments: [{ recipientId: intent.memberId,
          occurrenceId: checked.occurrence.occurrenceId,
          logicalOccurrenceId: checked.occurrence.logicalOccurrenceId || checked.occurrence.occurrenceId,
          occurrence: checked.occurrence, cellKey: intent.cellKey,
          positionId, position, assignmentStatus: "assigned" }],
      });
    };
    const makePatch = (intent, attempt, acceptedCoverage = [], contentSnapshot = null) => {
      const currentAuthorization = intent?.automaticAuthorization;
      const authorizationMatches = automaticContext
        ? automaticContext.kind === "automatic_availability"
          ? currentAuthorization?.kind === "automatic_availability" &&
            currentAuthorization?.actionId === automaticContext.actionId &&
            currentAuthorization?.purpose === automaticContext.purpose &&
            currentAuthorization?.cycleId === automaticContext.cycleId &&
            currentAuthorization?.formId === automaticContext.formId &&
            currentAuthorization?.payloadFingerprint === approvalVersion
          : automaticContext.kind === "automatic_scheduling"
            ? currentAuthorization?.kind === "automatic_scheduling" &&
              currentAuthorization?.actionId === automaticContext.actionId &&
              currentAuthorization?.purpose === automaticContext.purpose &&
              currentAuthorization?.payloadFingerprint === approvalVersion
          : intent?.intentType === "schedule_initial_notification" &&
            currentAuthorization?.actionId === automaticContext.actionId &&
            currentAuthorization?.publicationEventId === automaticContext.publicationEventId &&
            currentAuthorization?.payloadFingerprint === approvalVersion
        : intent?.approvalSnapshot?.approvalVersion === approvalVersion;
      if (!intent || intent.churchId !== churchId || intent.status !== "sending" ||
          intent.attemptId !== attemptId || !authorizationMatches ||
          intent.providerAcceptedAttemptId || !attempt || attempt.churchId !== churchId ||
          attempt.notificationIntentId !== intentId || attempt.attemptId !== attemptId ||
          attempt.providerCallStarted !== false || hasConfirmedSmsEvidence(attempt) || attempt.outcome === "unknown") {
        throw httpError(409, "This send claim changed before contacting the provider. Review delivery history.");
      }
      const dispatchAuthorizedAt = nowIso();
      return { providerCallStarted: true, providerCallStartedAt: dispatchAuthorizedAt, updatedAt: dispatchAuthorizedAt,
        ...(intent.intentType === "schedule_initial_notification" || intent.intentType === "schedule_change"
          ? { communicationContentSnapshot: contentSnapshot ? { ...contentSnapshot, dispatchAuthorizedAt } : null }
          : contentSnapshot ? { communicationContentSnapshot: { ...contentSnapshot, dispatchAuthorizedAt } } : {}),
        ...(intent.intentType === "schedule_initial_notification" || intent.intentType === "schedule_change" ||
            intent.automaticAuthorization?.kind === "automatic_scheduling"
          ? { assignmentCoverage: acceptedCoverage,
          assignmentCoverageCapturedAt: nowIso() } : {}),
        ...(intent.intentType === "replacement_request" ? replacementDispatchPatch : {}) };
    };
    let acceptedCoverage = [];
    let verifiedAutomaticPublication = null;
    let verifiedAutomaticAssignmentAuthorization = null;
    if (db) return db.runTransaction(async (transaction) => {
      const intentRef = db.collection(COLLECTIONS.notificationIntents).doc(intentId);
      const attemptRef = db.collection(COLLECTIONS.smsDeliveryAttempts).doc(attemptId);
      const [intentSnapshot, attemptSnapshot] = await Promise.all([
        transaction.get(intentRef), transaction.get(attemptRef),
      ]);
      const intent = intentSnapshot.exists ? { intentId: intentSnapshot.id, ...intentSnapshot.data() } : null;
      const attempt = attemptSnapshot.exists ? { attemptId: attemptSnapshot.id, ...attemptSnapshot.data() } : null;
      if (automaticContext?.kind === "automatic_availability") {
        const automatic = await readAutomaticAvailabilitySmsAuthorization({
          churchId, teamId: intent?.automaticAuthorization?.teamId,
          cycleId: automaticContext.cycleId, formId: automaticContext.formId,
          recipientId: intent?.recipientId, actionId: automaticContext.actionId,
          claimToken: automaticContext.claimToken,
          authorization: intent?.automaticAuthorization, purpose: automaticContext.purpose,
          requireServerGate: true, transaction,
          read: async (collection, id) => {
            const snapshot = await transaction.get(db.collection(collection).doc(id));
            return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
          },
        });
        if (!automatic.eligible || intent?.automaticAuthorization?.payloadFingerprint !== approvalVersion) {
          const disposition = automatic.reasonCode === "configuration_unavailable" ? "configuration_unavailable"
            : automatic.reasonCode === "stale_claim" ? "deferred" : "review_required";
          const error = httpError(disposition === "configuration_unavailable" ? 503 : 409,
            automatic.reason || "The automatic availability SMS authorization changed before dispatch.");
          error.automaticSmsDisposition = disposition;
          throw error;
        }
      } else if (automaticContext?.kind === "automatic_schedule") {
        const automatic = await readAutomaticScheduleSmsAuthorization({
          churchId, teamId: intent?.automaticAuthorization?.teamId,
          scheduleId: intent?.sourceId, actionId: automaticContext.actionId,
          claimToken: automaticContext.claimToken,
          authorization: intent?.automaticAuthorization, requireServerGate: true, transaction,
          read: async (collection, id) => {
            const snapshot = await transaction.get(db.collection(collection).doc(id));
            return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
          },
        });
        if (!automatic.eligible || intent?.automaticAuthorization?.payloadFingerprint !== approvalVersion) {
          const disposition = automatic.reasonCode === "configuration_unavailable" ? "configuration_unavailable"
            : automatic.reasonCode === "stale_claim" ? "deferred" : "review_required";
          const error = httpError(disposition === "configuration_unavailable" ? 503 : 409,
            automatic.reason || "The automatic schedule SMS authorization changed before dispatch.");
          error.automaticSmsDisposition = disposition;
          throw error;
        }
        verifiedAutomaticPublication = automatic;
      } else if (automaticContext?.kind === "automatic_scheduling") {
        const automatic = await readAutomaticAssignmentSmsAuthorization({
          churchId, teamId: intent?.automaticAuthorization?.teamId,
          scheduleId: intent?.sourceId, actionId: automaticContext.actionId,
          claimToken: automaticContext.claimToken, authorization: intent?.automaticAuthorization,
          requireServerGate: true, transaction,
          read: async (collection, id) => {
            const snapshot = await transaction.get(db.collection(collection).doc(id));
            return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
          },
        });
        acceptedCoverage = automatic.coverage || [];
        if (!automatic.eligible || JSON.stringify(acceptedCoverage) !==
            JSON.stringify(intent?.automaticAuthorization?.assignmentCoverage || [])) {
          const disposition = automatic.reasonCode === "configuration_unavailable" ? "configuration_unavailable"
            : ["stale_claim", "spacing_deferred"].includes(automatic.reasonCode) ? "deferred"
              : ["expired", "spacing_suppressed"].includes(automatic.reasonCode) ? "skipped" : "review_required";
          const error = httpError(disposition === "configuration_unavailable" ? 503 : 409,
            automatic.reason || "The assignment SMS authorization changed before dispatch.");
          error.automaticSmsDisposition = disposition;
          error.automaticSmsRetryAt = automatic.retryAt || "";
          throw error;
        }
        verifiedAutomaticAssignmentAuthorization = automatic;
      }
      if (intent?.intentType === "replacement_request") {
        communicationContentSnapshot = await replacementCommunicationContentFor(intent, async (collection, id) => {
          const snapshot = await transaction.get(db.collection(collection).doc(id));
          return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
        });
      }
      let reservationSchedule = null;
      if (intent?.intentType === "schedule_initial_notification") {
        const scheduleRef = db.collection(COLLECTIONS.teamSchedules).doc(intent.sourceId);
        const scheduleSnapshot = await transaction.get(scheduleRef);
        const schedule = scheduleSnapshot.exists ? { scheduleId: scheduleSnapshot.id, ...scheduleSnapshot.data() } : null;
        if (!schedule || schedule.churchId !== churchId || (intent.teamId && schedule.teamId !== intent.teamId) ||
            schedule.archivedAt || schedule.published === false) {
          throw httpError(409, "The published schedule changed before SMS dispatch.");
        }
        reservationSchedule = schedule;
        acceptedCoverage = initialScheduleSmsCoverageSnapshot({ churchId, scheduleId: intent.sourceId, schedule,
          memberId: intent.memberId, timeZone: assignmentTimeZone || schedule.serviceTimeZone || "UTC",
          hashValue, now: Date.now() });
        if (!acceptedCoverage.length || JSON.stringify(acceptedCoverage) !== JSON.stringify(assignmentCoverage)) {
          throw httpError(409, "The volunteer's assignment coverage changed before SMS dispatch. Review the schedule again.");
        }
        const positionIds = [...new Set(acceptedCoverage.map((row) => row.positionId))];
        const positions = await Promise.all(positionIds.map((positionId) =>
          transaction.get(db.collection(COLLECTIONS.teamPositions).doc(positionId))));
        if (positions.some((snapshot) => !snapshot.exists || snapshot.data().churchId !== churchId ||
            snapshot.data().teamId !== schedule.teamId || snapshot.data().archivedAt)) {
          throw httpError(409, "An assignment position changed before SMS dispatch.");
        }
        communicationContentSnapshot = makeInitialSmsCommunicationContentSnapshot({
          intent,
          schedule,
          coverage: acceptedCoverage,
          positions: positions.map((snapshot, index) => ({ positionId: positionIds[index], ...snapshot.data() })),
          message: renderedMessage,
        });
      }
      if (intent?.intentType === "schedule_change" && intent.scheduleChangeAuthorization) {
        const scheduleRef = db.collection(COLLECTIONS.teamSchedules).doc(intent.sourceId);
        const scheduleSnapshot = await transaction.get(scheduleRef);
        const schedule = scheduleSnapshot.exists ? scheduleSnapshot.data() : null;
        if (!schedule || schedule.churchId !== churchId || schedule.teamId !== intent.teamId ||
            schedule.archivedAt || schedule.published === false || !intent.assignmentCoverage?.length) {
          throw httpError(409, "The published schedule changed before schedule update SMS dispatch.");
        }
        reservationSchedule = schedule;
        acceptedCoverage = intent.assignmentCoverage;
        communicationContentSnapshot = makeScheduleChangeSmsCommunicationContentSnapshot({
          intent, message: renderedMessage,
        });
      }
      const assignmentSms = intent?.sourceType === "team_schedule" && intent?.channel === "sms" &&
        (intent.intentType === "schedule_initial_notification" || intent.intentType === "schedule_change" ||
          (intent.automaticAuthorization?.kind === "automatic_scheduling" &&
            ["assignment_confirmation_follow_up", "upcoming_service_reminder"].includes(intent.intentType)));
      if (assignmentSms) {
        const reservationScope = acceptedCoverage.length ? acceptedCoverage : intent.assignmentCoverage || [];
        const reservationOwnerOperationId = String(intent.scheduleChangeOperationId || intent.operationId ||
          intent.automaticAuthorization?.actionId || intent.batchId || intent.intentId || "");
        if (reservationScope.length && reservationOwnerOperationId) {
          const reservationRows = scheduleAssignmentReservationRows({ churchId, scheduleId: intent.sourceId,
            memberId: intent.memberId, slots: reservationScope, hashValue,
            collections: COLLECTIONS, db, schedule: reservationSchedule });
          const reservationByAssignment = new Map(reservationRows.map((row) =>
            [`${row.logicalOccurrenceId}\u0000${row.cellKey}`, row]));
          if (acceptedCoverage.length) acceptedCoverage = acceptedCoverage.map((slot) => {
            const reservation = reservationByAssignment.get(`${slot.logicalOccurrenceId || slot.occurrenceId}\u0000${slot.cellKey}`);
            return reservation ? { ...slot, assignmentGeneration: slot.assignmentGeneration || reservation.assignmentGeneration || "",
              assignmentCreatedAt: slot.assignmentCreatedAt || reservation.assignmentCreatedAt || "" } : slot;
          });
          const reservationSnapshots = await Promise.all(reservationRows.map((row) => transaction.get(row.ref)));
          const expiredPreparingOwners = [...new Set(reservationSnapshots.flatMap((snapshot) => {
            if (!snapshot.exists) return [];
            const row = snapshot.data();
            return row.state === "preparing" && Date.parse(row.expiresAt || "") <= Date.now() &&
              row.ownerOperationId !== reservationOwnerOperationId && row.ownerOperationId ? [row.ownerOperationId] : [];
          }))];
          const ownerSnapshots = await Promise.all(expiredPreparingOwners.map((ownerId) =>
            transaction.get(db.collection(COLLECTIONS.teamSchedulingActions).doc(ownerId))));
          const owners = new Map(expiredPreparingOwners.map((ownerId, index) => [ownerId, ownerSnapshots[index]]));
          const publicationAuthorization = verifiedAutomaticPublication &&
            resolvePublishedScheduleNotificationAuthorization({
              defaults: verifiedAutomaticPublication.defaults,
              override: verifiedAutomaticPublication.override,
              at: verifiedAutomaticPublication.action?.publicationTransitionAt,
            });
          const explicitlyAuthorizedBothChannels = automaticContext?.kind === "automatic_schedule" &&
            intent.automaticAuthorization?.effectiveChannel === "both" &&
            verifiedAutomaticPublication?.action?.notificationChannels?.email === true &&
            verifiedAutomaticPublication?.action?.notificationChannels?.sms === true &&
            publicationAuthorization?.email === true && publicationAuthorization?.sms === true;
          const conflict = reservationSnapshots.some((snapshot) => {
            if (!snapshot.exists) return false;
            const row = snapshot.data();
            const sameOwner = row.ownerOperationId === reservationOwnerOperationId &&
              row.intentId === reservationOwnerOperationId;
            const authorizedChannelHandoff = isAuthorizedInitialPublicationChannelHandoff(row,
              reservationRows.find((reservation) => reservation.logicalOccurrenceId === row.logicalOccurrenceId &&
                reservation.cellKey === row.cellKey && reservation.assignmentGeneration === row.assignmentGeneration), {
                ownerOperationId: reservationOwnerOperationId, intentId: reservationOwnerOperationId,
                channel: "sms", purpose: intent.intentType,
                explicitlyAuthorizedBothChannels,
              });
            const automaticPurposeHandoff = ["assignment_confirmation_follow_up", "upcoming_service_reminder"]
              .includes(intent.intentType) && automaticContext?.kind === "automatic_scheduling" &&
              verifiedAutomaticAssignmentAuthorization?.eligible === true && row.channel === "sms" &&
              ["schedule_initial_notification", "assignment_confirmation_follow_up", "upcoming_service_reminder"]
                .includes(row.purpose);
            const reviewedChangeHandoff = intent.intentType === "schedule_change" &&
              intent.scheduleChangeAuthorization?.operationId === reservationOwnerOperationId &&
              Boolean(intent.scheduleChangeAuthorization?.actorUid && intent.scheduleChangeAuthorization?.reviewToken) &&
              ["schedule_initial_notification", "schedule_assignment_email_notification", "schedule_change"]
                .includes(row.purpose);
            const authorizedPurposeHandoff = row.state === "accepted" &&
              (automaticPurposeHandoff || reviewedChangeHandoff) && reservationRows.some((reservation) =>
                reservation.logicalOccurrenceId === row.logicalOccurrenceId && reservation.cellKey === row.cellKey &&
                reservation.assignmentGeneration === row.assignmentGeneration &&
                (intent.assignmentCoverage || acceptedCoverage).some((slot) =>
                  (slot.logicalOccurrenceId || slot.occurrenceId) === reservation.logicalOccurrenceId &&
                  slot.cellKey === reservation.cellKey &&
                  String(slot.assignmentGeneration || reservation.assignmentGeneration || "") ===
                    String(row.assignmentGeneration || "")));
            if (row.state === "accepted") return !(authorizedChannelHandoff || authorizedPurposeHandoff);
            if (sameOwner) {
              if (row.channel !== "sms" || row.purpose !== intent.intentType) return true;
              return !["preparing", "authorized", "failed", "suppressed", "released", "retryable_failure"].includes(String(row.state || ""));
            }
            if (["failed", "suppressed", "released"].includes(String(row.state || ""))) return false;
            if (row.state === "preparing" && Date.parse(row.expiresAt || "") <= Date.now()) {
              const owner = owners.get(row.ownerOperationId);
              const active = owner?.exists && !["completed", "sent", "failed", "cancelled", "canceled",
                "review_required", "suppressed"].includes(String(owner.data()?.state || ""));
              return Boolean(active);
            }
            return true;
          });
          if (conflict) {
            const error = httpError(409, "An overlapping assignment delivery is active or uncertain. Retry after it is reconciled.");
            error.scheduleAssignmentReservationConflict = true;
            if (intent.intentType === "schedule_change") error.scheduleChangeOutcome = "retryable";
            if (["automatic_schedule", "automatic_scheduling"].includes(automaticContext?.kind)) {
              error.automaticSmsDisposition = "deferred";
              error.automaticSmsRetryAt = new Date(Date.now() + 30_000).toISOString();
            }
            throw error;
          }
          const timestamp = nowIso();
          for (const row of reservationRows) transaction.set(row.ref, { churchId, scheduleId: intent.sourceId,
            recipientId: intent.memberId, occurrenceId: row.occurrenceId, logicalOccurrenceId: row.logicalOccurrenceId,
            cellKey: row.cellKey, assignmentGeneration: row.assignmentGeneration,
            ownerOperationId: reservationOwnerOperationId, intentId: reservationOwnerOperationId,
            channel: "sms", purpose: intent.intentType, state: "sending", expiresAt: null, updatedAt: timestamp },
          { merge: true });
        }
      }
      const patch = makePatch(intent, attempt, acceptedCoverage, communicationContentSnapshot);
      transaction.set(attemptRef, patch, { merge: true });
      if (intent?.intentType === "schedule_initial_notification" || intent?.intentType === "schedule_change") {
        transaction.set(intentRef, { assignmentCoverage: acceptedCoverage,
          assignmentCoverageCapturedAt: patch.assignmentCoverageCapturedAt,
          communicationContentSnapshot: patch.communicationContentSnapshot || null,
          updatedAt: patch.updatedAt }, { merge: true });
      }
      if (intent?.automaticAuthorization?.kind === "automatic_scheduling") {
        transaction.set(intentRef, { assignmentCoverage: acceptedCoverage,
          assignmentCoverageCapturedAt: patch.assignmentCoverageCapturedAt, updatedAt: patch.updatedAt }, { merge: true });
      }
      if (intent.intentType === "replacement_request") {
        transaction.set(intentRef, { ...replacementDispatchPatch,
          ...(patch.communicationContentSnapshot ? { communicationContentSnapshot: patch.communicationContentSnapshot } : {}),
          updatedAt: patch.updatedAt }, { merge: true });
      }
      return patch;
    });
    return withSmsDeliveryLock(getDoc, `${churchId}|${intentId}`, async () => {
      const [intent, attempt] = await Promise.all([
        getDoc(COLLECTIONS.notificationIntents, intentId),
        getDoc(COLLECTIONS.smsDeliveryAttempts, attemptId),
      ]);
      if (automaticContext?.kind === "automatic_availability") {
        const automatic = await readAutomaticAvailabilitySmsAuthorization({
          churchId, teamId: intent?.automaticAuthorization?.teamId,
          cycleId: automaticContext.cycleId, formId: automaticContext.formId,
          recipientId: intent?.recipientId, actionId: automaticContext.actionId,
          claimToken: automaticContext.claimToken,
          authorization: intent?.automaticAuthorization, purpose: automaticContext.purpose,
          requireServerGate: true,
        });
        if (!automatic.eligible || intent?.automaticAuthorization?.payloadFingerprint !== approvalVersion) {
          const disposition = automatic.reasonCode === "configuration_unavailable" ? "configuration_unavailable"
            : automatic.reasonCode === "stale_claim" ? "deferred" : "review_required";
          const error = httpError(disposition === "configuration_unavailable" ? 503 : 409,
            automatic.reason || "The automatic availability SMS authorization changed before dispatch.");
          error.automaticSmsDisposition = disposition;
          throw error;
        }
      } else if (automaticContext?.kind === "automatic_schedule") {
        const automatic = await readAutomaticScheduleSmsAuthorization({
          churchId, teamId: intent?.automaticAuthorization?.teamId,
          scheduleId: intent?.sourceId, actionId: automaticContext.actionId,
          claimToken: automaticContext.claimToken,
          authorization: intent?.automaticAuthorization, requireServerGate: true,
        });
        if (!automatic.eligible || intent?.automaticAuthorization?.payloadFingerprint !== approvalVersion) {
          const disposition = automatic.reasonCode === "configuration_unavailable" ? "configuration_unavailable"
            : automatic.reasonCode === "stale_claim" ? "deferred" : "review_required";
          const error = httpError(disposition === "configuration_unavailable" ? 503 : 409,
            automatic.reason || "The automatic schedule SMS authorization changed before dispatch.");
          error.automaticSmsDisposition = disposition;
          throw error;
        }
      } else if (automaticContext?.kind === "automatic_scheduling") {
        const automatic = await readAutomaticAssignmentSmsAuthorization({
          churchId, teamId: intent?.automaticAuthorization?.teamId,
          scheduleId: intent?.sourceId, actionId: automaticContext.actionId,
          claimToken: automaticContext.claimToken, authorization: intent?.automaticAuthorization,
          requireServerGate: true,
        });
        acceptedCoverage = automatic.coverage || [];
        if (!automatic.eligible || JSON.stringify(acceptedCoverage) !==
            JSON.stringify(intent?.automaticAuthorization?.assignmentCoverage || [])) {
          const disposition = automatic.reasonCode === "configuration_unavailable" ? "configuration_unavailable"
            : ["stale_claim", "spacing_deferred"].includes(automatic.reasonCode) ? "deferred"
              : ["expired", "spacing_suppressed"].includes(automatic.reasonCode) ? "skipped" : "review_required";
          const error = httpError(disposition === "configuration_unavailable" ? 503 : 409,
            automatic.reason || "The assignment SMS authorization changed before dispatch.");
          error.automaticSmsDisposition = disposition;
          error.automaticSmsRetryAt = automatic.retryAt || "";
          throw error;
        }
      }
      if (intent?.intentType === "replacement_request") {
        communicationContentSnapshot = await replacementCommunicationContentFor(intent, getDoc);
      }
      acceptedCoverage = intent?.intentType === "schedule_initial_notification"
        ? initialScheduleSmsCoverageSnapshot({ churchId, scheduleId: intent.sourceId,
          schedule: await getDoc(COLLECTIONS.teamSchedules, intent.sourceId), memberId: intent.memberId,
          timeZone: assignmentTimeZone, hashValue, now: Date.now() }) : acceptedCoverage;
      if (intent?.intentType === "schedule_initial_notification" &&
          (!acceptedCoverage.length || JSON.stringify(acceptedCoverage) !== JSON.stringify(assignmentCoverage))) {
        throw httpError(409, "The volunteer's assignment coverage changed before SMS dispatch. Review the schedule again.");
      }
      if (intent?.intentType === "schedule_initial_notification") {
        const schedule = await getDoc(COLLECTIONS.teamSchedules, intent.sourceId);
        const positionIds = [...new Set(acceptedCoverage.map((row) => row.positionId))];
        const positions = await Promise.all(positionIds.map(async (positionId) => ({
          positionId,
          ...(await getDoc(COLLECTIONS.teamPositions, positionId) || {}),
        })));
        communicationContentSnapshot = makeInitialSmsCommunicationContentSnapshot({
          intent, schedule, coverage: acceptedCoverage, positions, message: renderedMessage,
        });
      }
      const patch = makePatch(intent, attempt, acceptedCoverage, communicationContentSnapshot);
      await setDoc(COLLECTIONS.smsDeliveryAttempts, attemptId, patch, { merge: true });
      if (intent?.intentType === "schedule_initial_notification") await setDoc(COLLECTIONS.notificationIntents,
        intentId, { assignmentCoverage: acceptedCoverage, assignmentCoverageCapturedAt: patch.assignmentCoverageCapturedAt,
          communicationContentSnapshot: patch.communicationContentSnapshot || null,
          updatedAt: patch.updatedAt }, { merge: true });
      if (intent?.automaticAuthorization?.kind === "automatic_scheduling") await setDoc(COLLECTIONS.notificationIntents,
        intentId, { assignmentCoverage: acceptedCoverage, assignmentCoverageCapturedAt: patch.assignmentCoverageCapturedAt,
          updatedAt: patch.updatedAt }, { merge: true });
      if (intent.intentType === "replacement_request") {
        await setDoc(COLLECTIONS.notificationIntents, intentId,
          { ...replacementDispatchPatch,
            ...(patch.communicationContentSnapshot ? { communicationContentSnapshot: patch.communicationContentSnapshot } : {}),
            updatedAt: patch.updatedAt }, { merge: true });
      }
      return patch;
    });
  };

  const sendIntentOperation = async ({
    req = null, res, churchId: requestedChurchId, intentId: requestedIntentId,
    confirmed, approvalVersion, csrfValidated = false, backgroundContext = null,
  }) => {
    let attemptId = "";
    let intent = null;
    let initialIntentState = null;
    let providerCallStarted = false;
    let scopedAccess = false;
    let confirmedResult = null;
    let automaticContext = null;
    try {
      if (!backgroundContext && !csrfValidated) await assertCsrf(req);
      const churchId = normalize(requestedChurchId);
      const intentId = normalize(requestedIntentId);
      const currentIntent = await getDoc(COLLECTIONS.notificationIntents, intentId);
      initialIntentState = currentIntent;
      if (!currentIntent || currentIntent.churchId !== churchId || (currentIntent.channel && currentIntent.channel !== "sms")) {
        throw httpError(404, "Message preview not found.");
      }
      const readBackgroundApproval = async () => {
        if (!backgroundContext || ["automatic_schedule", "automatic_availability"].includes(backgroundContext.kind) || !isScheduleBulkDispatchReady()) throw httpError(503, SCHEDULE_SMS_NOT_READY_ERROR);
        const batch = await getBatchForChurch(backgroundContext.batchId, churchId);
        if (!ownsScheduleBatchLease(batch, backgroundContext.ownership) || batch.status !== "dispatching") {
          throw httpError(409, "This schedule dispatcher no longer owns the batch.");
        }
        const recipient = (batch.approval?.recipients || []).find((row) => row.intentId === intentId);
        if (!recipient || recipient.approvalVersion !== currentIntent.approvalSnapshot?.approvalVersion ||
            recipient.message !== currentIntent.message || currentIntent.batchId !== batch.batchId ||
            currentIntent.sourceType !== "team_schedule" || currentIntent.sourceId !== batch.scheduleId) {
          throw httpError(409, "This approved message no longer matches its saved review.");
        }
        const access = await authorizeScheduleActor({
          churchId, scheduleId: batch.scheduleId, actorUid: batch.approval.actorUid,
        });
        return { batch, recipient, access };
      };
      automaticContext = ["automatic_schedule", "automatic_availability", "automatic_scheduling"].includes(backgroundContext?.kind)
        ? backgroundContext : null;
      let backgroundApproval = backgroundContext && !automaticContext ? await readBackgroundApproval() : null;
      const access = automaticContext ? { scoped: false } : backgroundApproval?.access || await authorizeIntent(req, churchId, currentIntent);
      scopedAccess = Boolean(access.scoped);
      const authorizationFingerprint = accessFingerprintFor(access);
      const actorUid = automaticContext ? "" : backgroundApproval?.batch.approval.actorUid || access.admin?.user?.uid;
      if (currentIntent.intentType === "schedule_initial_notification" && !backgroundContext) {
        throw httpError(503, SCHEDULE_SMS_DISABLED_ERROR);
      }
      if (confirmed !== true || !normalize(approvalVersion)) throw httpError(400, "Review and confirm this exact SMS before sending.");
      if (backgroundApproval && normalize(approvalVersion) !== backgroundApproval.recipient.approvalVersion) {
        throw httpError(409, "This approved message no longer matches its saved review.");
      }
      attemptId = createId("smsAttempt");
      const claimed = await claimIntent({
        intentId, churchId, actorUid, attemptId,
        approvalVersion: normalize(approvalVersion), authorizationFingerprint,
        allowExpiredReview: Boolean(backgroundContext),
        automaticContext: automaticContext ? {
          kind: automaticContext.kind,
          actionId: automaticContext.actionId,
          publicationEventId: automaticContext.publicationEventId,
          payloadFingerprint: automaticContext.payloadFingerprint,
          purpose: automaticContext.purpose,
          cycleId: automaticContext.cycleId,
          formId: automaticContext.formId,
          claimToken: automaticContext.claimToken,
          now: automaticContext.now,
        } : null,
      });
      intent = claimed.next;
      const attempt = claimed.attempt;
      let phoneNumber = claimed.validated.phoneNumber;
      let config = claimed.validated.config;
      // A final read immediately before the external side effect catches a
      // roster edit, opt-out, schedule change, or disablement after approval.
      const responseUrlOverride = automaticContext
        ? intent.automaticAuthorization?.responseUrl || ""
        : intent.approvalSnapshot?.responseUrl || "";
      const finalCheck = automaticContext ? null : await validateIntent(intent, { responseUrlOverride });
      backgroundApproval = backgroundContext && !automaticContext ? await readBackgroundApproval() : null;
      const finalAccess = automaticContext ? { scoped: false } : backgroundApproval?.access || await authorizeIntent(req, churchId, intent);
      const finalAuthorizationFingerprint = accessFingerprintFor(finalAccess);
      if (!automaticContext) {
        finalCheck.availabilityAccessFingerprint = finalAuthorizationFingerprint;
        if (!reviewStillMatches(intent, finalCheck,
          intent.approvalSnapshot?.approvalVersion || "", finalAuthorizationFingerprint, { allowExpired: Boolean(backgroundContext) })) {
          throw httpError(409, "The recipient, phone number, consent, source, or message changed. Review and confirm the current preview again.");
        }
        phoneNumber = finalCheck.phoneNumber;
        config = finalCheck.config;
      }
      await setDoc(COLLECTIONS.smsDeliveryAttempts, attemptId, {
        phoneNumberSnapshot: phoneNumber,
        updatedAt: nowIso(),
      }, { merge: true });
      const latestClaim = await getDoc(COLLECTIONS.notificationIntents, intentId);
      if (!latestClaim || latestClaim.churchId !== churchId || latestClaim.attemptId !== attemptId ||
          latestClaim.status !== "sending" || (automaticContext
            ? latestClaim.automaticAuthorization?.payloadFingerprint !== approvalVersion
            : latestClaim.approvalSnapshot?.approvalVersion !== approvalVersion) ||
          (latestClaim.providerAcceptedAttemptId && latestClaim.providerAcceptedAttemptId !== attemptId)) {
        throw httpError(409, "This send claim changed or a prior attempt was accepted. Review delivery history.");
      }
      intent = latestClaim;
      let result;
      // Recheck after the durable attempt checkpoint. This is the last external
      // authorization/eligibility read before the transaction that opens the
      // provider-call gate; that transaction independently fences the vacancy.
      const dispatchCheck = await validateIntent(intent, {
        responseUrlOverride,
      });
      const dispatchBackgroundApproval = backgroundContext && !automaticContext ? await readBackgroundApproval() : null;
      const dispatchAccess = automaticContext ? { scoped: false } : dispatchBackgroundApproval?.access || await authorizeIntent(req, churchId, intent);
      const dispatchAuthorizationFingerprint = accessFingerprintFor(dispatchAccess);
      dispatchCheck.availabilityAccessFingerprint = dispatchAuthorizationFingerprint;
      const dispatchAutomaticFingerprint = automaticContext?.kind === "automatic_availability"
        ? automaticAvailabilitySmsPayloadFingerprintFor({
          churchId, teamId: intent.automaticAuthorization?.teamId,
          cycleId: intent.automaticAuthorization?.cycleId, formId: intent.formId,
          recipientId: intent.recipientId, purpose: intent.automaticAuthorization?.purpose,
          memberId: intent.memberId, message: dispatchCheck.message,
          sourceFingerprint: dispatchCheck.sourceFingerprint,
          destinationFingerprint: destinationFingerprintFor(dispatchCheck.phoneNumber),
        })
        : automaticContext?.kind === "automatic_scheduling"
          ? automaticAssignmentSmsPayloadFingerprintFor({ churchId,
              teamId: intent.automaticAuthorization?.teamId, scheduleId: intent.sourceId,
              memberId: intent.memberId, purpose: intent.automaticAuthorization?.purpose,
              message: dispatchCheck.message, destinationFingerprint: destinationFingerprintFor(dispatchCheck.phoneNumber),
              assignmentCoverage: intent.automaticAuthorization?.assignmentCoverage,
              responseUrl: intent.automaticAuthorization?.responseUrl,
              sourceFingerprint: dispatchCheck.sourceFingerprint })
        : automaticContext ? automaticScheduleSmsPayloadFingerprintFor({
        churchId, teamId: intent.automaticAuthorization?.teamId, scheduleId: intent.sourceId,
        memberId: intent.memberId, message: dispatchCheck.message, sourceFingerprint: dispatchCheck.sourceFingerprint,
        destinationFingerprint: destinationFingerprintFor(dispatchCheck.phoneNumber),
        assignmentSnapshotHash: intent.automaticAuthorization?.assignmentSnapshotHash,
      }) : "";
      if (automaticContext && dispatchAutomaticFingerprint !== approvalVersion) {
        throw httpError(409, automaticContext.kind === "automatic_availability"
          ? "The automatic availability SMS message changed before dispatch. Review the current form again."
          : "The automatic schedule SMS message changed before dispatch. Review the current publication again.");
      }
      if (!automaticContext && !reviewStillMatches(intent, dispatchCheck, approvalVersion,
        dispatchAuthorizationFingerprint, { allowExpired: Boolean(backgroundContext) })) {
        throw httpError(409, "The recipient, phone number, consent, source, or message changed. Review and confirm the current preview again.");
      }
      if (!automaticContext && dispatchAuthorizationFingerprint !== finalAuthorizationFingerprint) {
        throw httpError(409, "Operator authorization changed. Review and confirm the current message again.");
      }
      const assignmentTimeZone = dispatchCheck.church?.serviceTimeZone || "UTC";
      const assignmentCoverage = intent.intentType === "schedule_initial_notification"
        ? initialScheduleSmsCoverageSnapshot({ churchId, scheduleId: intent.sourceId, schedule: dispatchCheck.schedule,
          memberId: intent.memberId, timeZone: assignmentTimeZone, hashValue, now: Date.now() }) : [];
      if (intent.intentType === "schedule_initial_notification" && !assignmentCoverage.length) {
        throw httpError(409, "No upcoming primary assignments remain for this volunteer.");
      }
      phoneNumber = dispatchCheck.phoneNumber;
      config = dispatchCheck.config;
      const provider = smsProviderFactory({ config, churchId });
      const callbackBase = validateTwilioStatusCallbackUrl();
      const callback = callbackBase ? new URL(callbackBase) : null;
      if (callback) {
        callback.searchParams.set("attempt", attemptId);
        callback.searchParams.set("correlation", attempt.callbackToken);
      }
      const statusCallbackUrl = callback?.toString();
      const dispatchAuthorizedAt = new Date();
      let replacementDispatchPatch = {};
      if (intent.intentType === "replacement_request") {
        const storedExpiry = Date.parse(intent.expiresAt || "");
        const expiresAtMs = Number.isFinite(storedExpiry)
          ? storedExpiry
          : replacementInvitationExpiry({
              authorizedAtMs: dispatchAuthorizedAt.getTime(), serviceStartsAt: dispatchCheck.occurrence?.startsAt,
            });
        if (!expiresAtMs || expiresAtMs <= dispatchAuthorizedAt.getTime()) {
          throw httpError(409, "This invitation has expired or the service has started.");
        }
        const dispatchAuthorizationAt = intent.dispatchAuthorizationAt || dispatchAuthorizedAt.toISOString();
        replacementDispatchPatch = {
          expiresAt: new Date(expiresAtMs).toISOString(),
          dispatchAuthorizationAt,
          deliveryAuthorization: intent.deliveryAuthorization?.kind === "manual"
            ? intent.deliveryAuthorization
            : { kind: "manual", actorUid: actorUid || null,
                authorizedAt: dispatchAuthorizationAt, action: "replacement_invitation_sms" },
        };
      }
      await markProviderCallStarted({ churchId, intentId, attemptId, approvalVersion,
        automaticContext: automaticContext ? { ...automaticContext, claimToken: automaticContext.claimToken } : null,
        replacementDispatchPatch, assignmentCoverage, assignmentTimeZone,
        expectedSourceFingerprint: intent.intentType === "replacement_request"
          ? intent.approvalSnapshot?.sourceFingerprint || "" : "",
        messageFingerprint: intent.intentType === "replacement_request"
          ? hashValue(String(dispatchCheck.message || "")) : "",
        renderedMessage: dispatchCheck.message || "" });
      providerCallStarted = true;
      try {
        result = await provider.sendMessage({ to: dispatchCheck.phoneNumber, body: dispatchCheck.message, statusCallbackUrl });
      } catch (error) {
        const definitive = error?.definitiveRejection === true;
        const outcome = definitive ? "failed" : "unknown";
        let retryableFailure = false;
        let reviewRequired = false;
        let retryAt = null;
        if (automaticContext && definitive) {
          const attemptCount = Number(intent?.automaticRetryCount || 0);
          const retryWindowStartedAt = Date.parse(intent?.automaticRetryWindowStartedAt || "");
          const withinRetryWindow = Number.isFinite(retryWindowStartedAt) &&
            Date.now() - retryWindowStartedAt <= AUTOMATIC_SCHEDULE_SMS_RETRY_WINDOW_MS;
          retryableFailure = error?.retryable === true && attemptCount < AUTOMATIC_SCHEDULE_SMS_MAX_ATTEMPTS && withinRetryWindow;
          reviewRequired = !retryableFailure;
          if (retryableFailure) retryAt = automaticSmsRetryAt(attemptCount);
        }
        const reconciled = await reconcileDelivery({ churchId, intentId, attemptId, update: {
          status: definitive ? "failed" : "pending", outcome,
          failureCode: String(error?.code || "provider_outcome_uncertain").slice(0, 80),
          failureMessage: safeProviderFailureMessage(error, "SMS provider outcome could not be confirmed."),
          ...(retryableFailure ? { retryableFailure: true, automaticRetryAt: retryAt } : {}),
          ...(reviewRequired ? { reviewRequired: true } : {}),
        } });
        await writeAvailabilityDeliveryFence(intent, attemptId,
          reconciled.intent?.status === "sent" ? "accepted" : outcome === "unknown" ? "unknown" : "failed",
          { providerMessageId: reconciled.attempt?.providerMessageId || "" });
        if (reconciled.intent?.status === "sent") {
          const responseAttempt = publicAttempt(reconciled.attempt || {});
          if (scopedAccess) {
            delete responseAttempt.phoneNumberSnapshot;
            delete responseAttempt.providerMessageId;
          }
          return res.json({ success: true, intent: safeIntentProjection(reconciled.intent), attempt: responseAttempt });
        }
        return res.status(definitive ? 502 : 202).json({ success: false, outcome,
          ...(retryableFailure ? { retryableFailure: true, retryAt } : {}),
          ...(reviewRequired ? { reviewRequired: true } : {}),
          errorMessage: definitive ? "The SMS provider rejected this message." : "The provider outcome is uncertain. Review delivery history before retrying." });
      }
      const providerMessageId = normalize(result?.providerMessageId);
      if (!providerMessageId) throw Object.assign(new Error("Provider accepted an SMS without returning its ID."), { code: "provider_outcome_uncertain" });
      const updatedAt = nowIso();
      confirmedResult = { providerMessageId, status: normalizeSmsDeliveryStatus(result.status), outcome: "confirmed" };
      const reconciled = await reconcileDelivery({ churchId, intentId, attemptId, update: confirmedResult });
      if (reconciled.ignored) throw httpError(409, "Provider evidence could not be associated with this send. Review delivery history.");
      await writeAvailabilityDeliveryFence(intent, attemptId, "accepted", { providerMessageId });
      const ledgerEntry = {
        recipient: phoneNumber,
        event: `sms.${intent.intentType}`,
        subject: intent.formId || intent.sourceId,
        occurrence: [intent.occurrenceId, intent.cellKey, intent.reminderRound || ""].filter(Boolean).join("#"),
      };
      await setDoc(
        COLLECTIONS.notificationDeliveries,
        hashValue(`${churchId}|${notificationDeliveryKey(ledgerEntry)}`),
        {
          deliveryKey: notificationDeliveryKey(ledgerEntry),
          ...ledgerEntry,
          churchId,
          channel: "sms",
          intentId,
          attemptId,
          providerMessageId,
          createdAt: updatedAt,
        },
        { merge: true },
      ).catch((error) => console.error("Could not update the shared notification delivery ledger", error));
      const responseAttempt = publicAttempt(reconciled.attempt || {
        ...attempt,
        providerMessageId,
        status: normalizeSmsDeliveryStatus(result.status),
        outcome: "confirmed",
        updatedAt,
      });
      if (scopedAccess) {
        delete responseAttempt.phoneNumberSnapshot;
        delete responseAttempt.providerMessageId;
      }
      return res.json({ success: true, intent: safeIntentProjection(reconciled.intent || { ...intent, status: "sent", attemptId, providerMessageId, sentAt: updatedAt }), attempt: responseAttempt });
    } catch (error) {
      console.error("notification_intent.send_failed", {
        intentId: intent?.intentId || normalize(requestedIntentId),
        errorName: error?.name || "Error",
        errorCode: String(error?.code || "").slice(0, 80),
        statusCode: Number.isInteger(error?.statusCode) ? error.statusCode : 500,
        providerCallStarted,
      });
      let failureReconciliation = null;
      let retryableFailure = false;
      let reviewRequired = false;
      let workDeferred = false;
      let workSkipped = false;
      let retryAt = null;
      const automaticDisposition = error?.automaticSmsDisposition || "";
      if (automaticContext && intent && !providerCallStarted && !confirmedResult) {
        if (automaticDisposition === "deferred") {
          workDeferred = true;
          retryAt = error?.automaticSmsRetryAt || new Date(Date.now() + 30_000).toISOString();
        } else if (automaticDisposition === "skipped") {
          workSkipped = true;
        } else {
          const knownTransient = automaticDisposition === "configuration_unavailable" || error?.retryable === true ||
            ["UNAVAILABLE", "DEADLINE_EXCEEDED", "ABORTED"].includes(String(error?.code || "")) ||
            error?.statusCode === 503;
          const attemptCount = Number(intent.automaticRetryCount || 0);
          const retryWindowStartedAt = Date.parse(intent.automaticRetryWindowStartedAt || "");
          const withinRetryWindow = Number.isFinite(retryWindowStartedAt) &&
            Date.now() - retryWindowStartedAt <= AUTOMATIC_SCHEDULE_SMS_RETRY_WINDOW_MS;
          retryableFailure = knownTransient && attemptCount < AUTOMATIC_SCHEDULE_SMS_MAX_ATTEMPTS && withinRetryWindow;
          reviewRequired = !retryableFailure;
          if (retryableFailure) retryAt = automaticSmsRetryAt(attemptCount);
        }
      }
      let scheduleChangeOutcome = "";
      if (intent?.intentType === "schedule_change" && intent.scheduleChangeAuthorization &&
          !providerCallStarted && !confirmedResult) {
        scheduleChangeOutcome = String(error?.scheduleChangeOutcome || "");
        if (scheduleChangeOutcome === "retryable" || error?.statusCode === 429 || error?.statusCode >= 500 ||
            ["UNAVAILABLE", "DEADLINE_EXCEEDED", "ABORTED", "RESOURCE_EXHAUSTED"].includes(String(error?.code || "").toUpperCase())) {
          retryableFailure = true;
          retryAt = new Date(Date.now() + 60_000).toISOString();
        } else if (scheduleChangeOutcome === "stale_review") {
          reviewRequired = true;
        }
      }
      if (error?.scheduleAssignmentReservationConflict && !providerCallStarted && !confirmedResult) {
        retryableFailure = true;
        workDeferred = true;
        retryAt = error?.automaticSmsRetryAt || new Date(Date.now() + 30_000).toISOString();
      }
      if (intent && attemptId) {
        failureReconciliation = await reconcileDelivery({ churchId: intent.churchId, intentId: intent.intentId, attemptId,
          update: confirmedResult || {
            status: providerCallStarted ? "pending" : "failed",
            outcome: providerCallStarted ? "unknown" : "not_sent",
            failureCode: String(error?.code || "dispatch_interrupted").slice(0, 80),
            failureMessage: safeIntentSendFailureMessage(error, "Could not send this message."),
            ...(scheduleChangeOutcome ? { scheduleChangeOutcome } : {}),
            ...(retryableFailure ? { retryableFailure: true, automaticRetryAt: retryAt } : {}),
            ...(reviewRequired ? { reviewRequired: true } : {}),
          },
        }).catch(() => null);
        await writeAvailabilityDeliveryFence(intent, attemptId,
          providerCallStarted || failureReconciliation?.intent?.status === "unknown" ? "unknown" : "failed",
          { providerMessageId: failureReconciliation?.attempt?.providerMessageId || "" }).catch(() => undefined);
      }
      const errorMessage = safeIntentSendFailureMessage(error, "Could not send this message.");
      const scopedErrorMessage = scopedAccess && /consent|opted out|mobile number|phone number/i.test(errorMessage)
        ? "This volunteer is not currently eligible for SMS."
        : errorMessage;
      const durableNotStarted = Boolean(failureReconciliation && !failureReconciliation.ignored &&
        failureReconciliation.attempt?.attemptId === attemptId &&
        failureReconciliation.attempt.providerCallStarted === false &&
        failureReconciliation.attempt.outcome === "not_sent" &&
        ["preview", "retryable_failure", "review_required"].includes(failureReconciliation.intent?.status) &&
        failureReconciliation.intent?.outcome === "not_sent");
      const deliveryIsUncertain = providerCallStarted || ["sending", "unknown"].includes(initialIntentState?.status) ||
        Boolean(initialIntentState?.providerAcceptedAttemptId) || (intent && !durableNotStarted);
      const outcome = confirmedResult ? "confirmed" : deliveryIsUncertain ? "unknown" : "not_sent";
      return res.status(error.statusCode || 500).json({ success: false, outcome,
        ...(retryableFailure ? { retryableFailure: true, retryAt } : {}),
        ...(reviewRequired ? { reviewRequired: true } : {}),
        ...(workDeferred ? { workDeferred: true, retryAt } : {}),
        ...(workSkipped ? { skipped: true } : {}),
        errorMessage: scopedErrorMessage, ...(error?.code === "AUTH_CSRF_MISMATCH" ? { code: error.code } : {}) });
    }
  };

  const sendIntent = (req, res) => sendIntentOperation({
    req, res,
    churchId: req.params.churchId,
    intentId: req.params.intentId,
    confirmed: req.body?.confirmed,
    approvalVersion: req.body?.approvalVersion,
  });

  const sendApprovedScheduleIntent = async ({ batch, ownership, recipient }) => {
    const response = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.payload = payload; return this; },
    };
    await sendIntentOperation({
      res: response,
      churchId: batch.churchId,
      intentId: recipient.intentId,
      confirmed: true,
      approvalVersion: recipient.approvalVersion,
      backgroundContext: { batchId: batch.batchId, ownership },
    });
    return { ...(response.payload || {}), statusCode: response.statusCode };
  };

  const ensureTeamIntakeIntent = async ({ churchId, formId, recipientId, actorUid }) => {
    const context = await resolveAvailabilityNotificationContext({
      churchId, formId, recipientId, sourceId: recipientId, memberId: "", intentType: "availability_request",
    }, actorUid);
    if (!context || context.recipient.churchId !== churchId || (formId && context.form.formId !== formId)) {
      throw httpError(404, "Individual intake request not found.");
    }
    const key = `availability_request|${context.form.formId}|${recipientId}`;
    const intentId = intentIdFor(hashValue, churchId, key);
    let intent = await getDoc(COLLECTIONS.notificationIntents, intentId);
    if (intent && ["sent", "sending", "unknown", "suppressed"].includes(intent.status)) {
      throw httpError(409, "This form request is already handled or has an uncertain provider outcome.");
    }
    if (!intent) {
      const message = buildTeamIntakeSms({
        churchName: context.church?.name,
        formName: context.form.name,
        publicUrl: context.publicUrl,
        intentType: "availability_request",
        collectsAvailability: intakeFormCollectsServiceAvailability(context.form.enabledFields, context.form.availabilityOccurrences),
      }).body;
      intent = createNotificationIntent({
        churchId, intentType: "availability_request", sourceType: "team_intake_recipient",
        sourceId: recipientId, formId: context.form.formId, recipientId,
        memberId: context.member.memberId, idempotencyKey: key, message, now: nowIso(),
      });
      const db = requireFirestore();
      if (db) {
        await db.runTransaction(async (transaction) => {
          const ref = db.collection(COLLECTIONS.notificationIntents).doc(intentId);
          const snapshot = await transaction.get(ref);
          if (!snapshot.exists) transaction.create(ref, { intentId, ...intent });
        });
        intent = await getDoc(COLLECTIONS.notificationIntents, intentId);
      } else {
        intent = await mutateIntent(churchId, intentId, (current) => current ? null : { intentId, ...intent });
      }
    }
    return { intent: { intentId, ...intent }, context };
  };

  const prepareTeamIntakeIntent = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = normalize(req.params.churchId);
      const formId = normalize(req.params.formId);
      const recipientId = normalize(req.params.recipientId);
      const access = await authorizeForm(req, churchId, formId);
      if (access.form.purpose === "team_availability" && !(await isAvailabilityRecipientInFormScope({ churchId, formId, recipientId }))) {
        throw httpError(404, "Individual request not found.");
      }
      const admin = access.admin;
      const { intent, context } = await ensureTeamIntakeIntent({
        churchId, formId, recipientId, actorUid: admin.user.uid,
      });
      const reviewed = await prepareIntentReview(intent, {
        authorizationFingerprint: accessFingerprintFor(access),
      });
      const safeRecipient = { ...context.recipient };
      delete safeRecipient.recipientToken;
      delete safeRecipient.recipientTokenHash;
      delete safeRecipient.recipientTokenCiphertext;
      delete safeRecipient.recipientTokenNonce;
      return res.json({
        success: true,
        recipient: safeRecipient,
        preview: {
          intentId: intent.intentId,
          intentType: intent.intentType,
          memberId: intent.memberId,
          message: access.scoped
            ? redactPersonalizedLinks(reviewed.validated.message)
            : reviewed.validated.message,
          approvalVersion: reviewed.approvalVersion,
          expiresAt: reviewed.intent.approvalSnapshot?.expiresAt || 0,
          eligible: reviewed.eligible,
          ...(access.scoped ? {} : { eligibilityStatus: reviewed.validated.eligibilityStatus }),
          phoneNumberSnapshot: access.scoped
            ? reviewed.validated.phoneNumber ? `••• ••• ${reviewed.validated.phoneNumber.slice(-4)}` : ""
            : reviewed.validated.phoneNumber || "",
          characterCount: measureSmsMessage(reviewed.validated.message).characterCount,
          segmentCount: measureSmsMessage(reviewed.validated.message).segmentCount,
          maskedPhoneNumber: reviewed.validated.phoneNumber ? `••• ••• ${reviewed.validated.phoneNumber.slice(-4)}` : "",
        },
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false, errorMessage: safeErrorMessage(error, "Could not prepare this individual intake message."), ...(error?.code === "AUTH_CSRF_MISMATCH" ? { code: error.code } : {}) });
    }
  };

  const sendTeamIntakeIntent = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = normalize(req.params.churchId);
      const formId = normalize(req.params.formId);
      const recipientId = normalize(req.params.recipientId);
      const access = await authorizeForm(req, churchId, formId);
      if (access.form.purpose === "team_availability" && !(await isAvailabilityRecipientInFormScope({ churchId, formId, recipientId }))) {
        throw httpError(404, "Individual request not found.");
      }
      const admin = access.admin;
      if (req.body?.confirmed !== true || !normalize(req.body?.approvalVersion)) {
        throw httpError(400, "Review and confirm this individual intake form SMS before sending.");
      }
      const { intent } = await ensureTeamIntakeIntent({
        churchId, formId, recipientId, actorUid: admin.user.uid,
      });
      const attemptResponse = {
        status(code) { res.status(code); return this; },
        json(payload) { return res.json({ ...payload, ...(payload.success ? { attempt: payload.attempt } : {}) }); },
      };
      return sendIntentOperation({
        req, res: attemptResponse, churchId, intentId: intent.intentId,
        confirmed: true, approvalVersion: req.body.approvalVersion, csrfValidated: true,
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false, errorMessage: safeErrorMessage(error, "Could not send this individual intake message."), ...(error?.code === "AUTH_CSRF_MISMATCH" ? { code: error.code } : {}) });
    }
  };

  const prepareReplacementInvitation = async (req, res) => {
    let createdInvitationId = "";
    let createdVacancyClaimId = "";
    let createdByThisRequest = false;
    try {
      await assertCsrf(req);
      const churchId = normalize(req.params.churchId);
      if (automaticSendsDisabled !== true) throw httpError(403, "Automatic notification sends are disabled by the server.");
      const scheduleId = normalize(req.body?.scheduleId);
      const occurrenceId = normalize(req.body?.occurrenceId);
      const cellKey = normalize(req.body?.cellKey);
      const memberId = normalize(req.body?.memberId);
      const channel = normalize(req.body?.channel || "sms");
      if (!scheduleId || !occurrenceId || !cellKey || !memberId) throw httpError(400, "Choose a schedule vacancy and replacement candidate.");
      if (!["sms", "email"].includes(channel)) throw httpError(400, "Choose email or text message delivery.");
      const access = await authorizeScheduleSource(req, churchId, scheduleId, cellKey);
      const admin = access.admin;
      const context = await validateReplacementCandidate({ churchId, scheduleId, occurrenceId, cellKey, memberId });
      const schedule = context.schedule;
      const church = context.church;
      if (!schedule || !church) throw httpError(404, "Schedule not found.");
      const db = requireFirestore();
      const vacancyClaimId = replacementVacancyClaimId({ churchId, scheduleId, occurrenceId, cellKey, hashValue });
      createdVacancyClaimId = vacancyClaimId;
      const vacancyGeneration = replacementVacancyGeneration({ schedule, occurrenceId, cellKey, hashValue });
      if (!vacancyGeneration) throw httpError(409, "This declined assignment changed. Refresh the schedule before preparing an invitation.");
      const prepareAt = Date.now();
      const intentRefFor = (id) => db?.collection(COLLECTIONS.notificationIntents).doc(id);
      const claimRef = db?.collection(COLLECTIONS.notificationBatches).doc(vacancyClaimId);
      const snapshotData = (snapshot) => snapshot?.exists ? snapshot.data() : null;
      const isInvitationExpired = (intent, startsAt) => {
        const expiresAt = Date.parse(intent?.expiresAt || "");
        const serviceStart = Date.parse(startsAt || "");
        return (Number.isFinite(expiresAt) && expiresAt <= prepareAt) ||
          (Number.isFinite(serviceStart) && serviceStart <= prepareAt);
      };
      const shouldInvalidateOwner = (owner, claim, startsAt, currentGeneration, currentResponse) => {
        if (!owner) return true;
        if (owner.replacementResolvedAt || RESOLVED_REPLACEMENT_STATES.has(owner.replacementState)) return true;
        if (isInvitationExpired(owner, startsAt)) return true;
        const ownerGeneration = claim?.vacancyGeneration || owner.vacancyGeneration || "";
        if (ownerGeneration && ownerGeneration !== currentGeneration) return true;
        const ownerHolder = owner.originalMemberId || "";
        const currentHolder = context.holderId || "";
        if (ownerHolder && currentHolder !== ownerHolder) return true;
        const declineAt = Date.parse(owner.originalDeclineRespondedAt || currentResponse?.respondedAt || "");
        const createdAt = Date.parse(owner.createdAt || "");
        if (declineAt && createdAt && createdAt < declineAt) return true;
        return false;
      };
      const makeIntent = (intentId, attempt, currentSchedule) => {
        const key = `replacement_request|${scheduleId}|${occurrenceId}|${cellKey}|${vacancyGeneration}|${memberId}|${attempt}`;
        const createdAt = nowIso();
        const originalResponse = readAssignmentResponse(currentSchedule.responses?.[occurrenceId]?.[cellKey], context.holderId || "");
        const base = createNotificationIntent({
          churchId, intentType: "replacement_request", sourceType: "team_schedule", sourceId: scheduleId,
          sourceVersion: normalize(currentSchedule.updatedAt), memberId, occurrenceId, cellKey,
          originalMemberId: context.holderId || "", idempotencyKey: key,
          message: messageFor({ intentType: "replacement_request", church, schedule: currentSchedule, occurrence: context.occurrence, positionName: context.position?.name || context.position?.label }),
          now: createdAt,
        });
        return {
          intentId, ...base, channel,
          status: channel === "email" ? "ready" : "preview",
          replacementState: "preparation",
          vacancyGeneration,
          vacancyClaimId,
          invitationAttempt: attempt,
          originalAssignmentCreatedAt: currentSchedule.primaryAssignmentCreatedAt?.[occurrenceId]?.[cellKey] || "",
          originalDeclineRespondedAt: originalResponse.respondedAt || "",
          preparedByUid: admin.user.uid,
        };
      };
      const finishSavedIntent = async (savedIntent) => {
        if (savedIntent.channel === "email") {
          return res.json({ success: true, intent: safeIntentProjection(savedIntent) });
        }
        if (savedIntent.replacementState !== "preparation" || !["preview", "ready", "failed"].includes(savedIntent.status)) {
          return res.json({ success: true, intent: safeIntentProjection(savedIntent) });
        }
        const currentAccess = await authorizeIntent(req, churchId, savedIntent);
        const reviewed = await prepareIntentReview(savedIntent, { authorizationFingerprint: accessFingerprintFor(currentAccess) });
        return res.json({ success: true, intent: reviewedIntentProjection(reviewed, currentAccess) });
      };

      let preparedIntent = null;
      if (db) {
        preparedIntent = await db.runTransaction(async (transaction) => {
          createdInvitationId = "";
          createdByThisRequest = false;
          const scheduleRef = db.collection(COLLECTIONS.teamSchedules).doc(scheduleId);
          const [scheduleSnapshot, claimSnapshot] = await Promise.all([
            transaction.get(scheduleRef), transaction.get(claimRef),
          ]);
          const currentSchedule = snapshotData(scheduleSnapshot);
          if (!currentSchedule || currentSchedule.churchId !== churchId || currentSchedule.archivedAt || currentSchedule.published === false) {
            throw httpError(409, "This schedule is no longer available for replacement invitations.");
          }
          const currentGeneration = replacementVacancyGeneration({ schedule: currentSchedule, occurrenceId, cellKey, hashValue });
          if (!currentGeneration || currentGeneration !== vacancyGeneration) throw httpError(409, "This declined assignment changed. Refresh the schedule before preparing an invitation.");
          const currentHolderId = readAssignmentCellHolderId(currentSchedule.assignments?.[occurrenceId]?.[cellKey]);
          const occurrence = (currentSchedule.occurrences || []).find((item) => item?.occurrenceId === occurrenceId);
          if (currentHolderId !== context.holderId || !occurrence) throw httpError(409, "This declined assignment changed. Refresh the schedule before preparing an invitation.");
          const claim = snapshotData(claimSnapshot);
          let owner = null;
          let ownerRef = null;
          let ownerSnapshot = null;
          if (claim?.intentId) {
            ownerRef = db.collection(COLLECTIONS.notificationIntents).doc(claim.intentId);
            ownerSnapshot = await transaction.get(ownerRef);
            owner = snapshotData(ownerSnapshot);
          }
          const activeClaim = claim && !claim.releasedAt && claim.status !== "released";
          if (activeClaim && claim.status === "preparing" && Number(claim.expiresAt || 0) > prepareAt) {
            throw httpError(409, "Another leader is preparing an invitation for this vacancy. Try again shortly.");
          }
          const currentResponse = readAssignmentResponse(currentSchedule.responses?.[occurrenceId]?.[cellKey], currentHolderId);
          if (activeClaim && owner && !shouldInvalidateOwner(owner, claim, occurrence.startsAt, currentGeneration, currentResponse)) {
            if (claim.memberId !== memberId) throw httpError(409, "Another candidate invitation is already active for this vacancy.");
            if (owner.channel !== channel) throw httpError(409, "Close the current invitation before changing its delivery method.");
            const updatedOwner = {
              ...owner,
              vacancyGeneration: owner.vacancyGeneration || currentGeneration,
              vacancyClaimId,
              originalAssignmentCreatedAt: owner.originalAssignmentCreatedAt || currentSchedule.primaryAssignmentCreatedAt?.[occurrenceId]?.[cellKey] || "",
              originalDeclineRespondedAt: owner.originalDeclineRespondedAt || readAssignmentResponse(currentSchedule.responses?.[occurrenceId]?.[cellKey], currentHolderId).respondedAt || "",
            };
            if (!owner.vacancyGeneration) transaction.set(ownerRef, {
              vacancyGeneration: updatedOwner.vacancyGeneration,
              vacancyClaimId,
              originalAssignmentCreatedAt: updatedOwner.originalAssignmentCreatedAt,
              originalDeclineRespondedAt: updatedOwner.originalDeclineRespondedAt,
              replacementState: owner.replacementState || "preparation",
              updatedAt: nowIso(),
            }, { merge: true });
            transaction.set(claimRef, { vacancyGeneration: currentGeneration, status: "active", expiresAt: 0 }, { merge: true });
            return updatedOwner;
          }
          const nextAttempt = Math.max(0, Number(claim?.invitationAttempt || 0)) + 1;
          const intentId = replacementInvitationIntentId({
            churchId, scheduleId, occurrenceId, cellKey, vacancyGeneration: currentGeneration,
            memberId, attempt: nextAttempt, hashValue,
          });
          const targetRef = intentRefFor(intentId);
          const targetSnapshot = await transaction.get(targetRef);
          if (targetSnapshot.exists) throw httpError(409, "This invitation history entry already exists. Refresh the schedule before trying again.");
          if (activeClaim && ownerRef && owner) {
            const expired = isInvitationExpired(owner, occurrence.startsAt);
            const resolvedAt = nowIso();
            transaction.set(ownerRef, {
              replacementState: expired ? "expired" : "obsolete",
              replacementStateReason: expired ? "expired_before_next_invitation" : "vacancy_generation_changed",
              replacementResolvedAt: resolvedAt,
              updatedAt: resolvedAt,
            }, { merge: true });
          }
          const created = makeIntent(intentId, nextAttempt, currentSchedule);
          transaction.create(targetRef, created);
          createdInvitationId = intentId;
          createdByThisRequest = true;
          transaction.set(claimRef, {
            batchId: vacancyClaimId, kind: "replacement_vacancy_claim", churchId, scheduleId,
            occurrenceId, cellKey, memberId, intentId, vacancyGeneration: currentGeneration,
            invitationAttempt: nextAttempt, createdAt: nowIso(), createdByUid: admin.user.uid,
            status: "active", expiresAt: 0, releasedAt: "",
          }, { merge: false });
          return created;
        });
      } else {
        preparedIntent = await runMemoryClaim(vacancyClaimId, async () => {
          const currentSchedule = await getDoc(COLLECTIONS.teamSchedules, scheduleId);
          if (!currentSchedule || currentSchedule.churchId !== churchId || currentSchedule.archivedAt || currentSchedule.published === false) {
            throw httpError(409, "This schedule is no longer available for replacement invitations.");
          }
          const currentGeneration = replacementVacancyGeneration({ schedule: currentSchedule, occurrenceId, cellKey, hashValue });
          if (!currentGeneration || currentGeneration !== vacancyGeneration) throw httpError(409, "This declined assignment changed. Refresh the schedule before preparing an invitation.");
          const claim = await getDoc(COLLECTIONS.notificationBatches, vacancyClaimId);
          const owner = claim?.intentId ? await getDoc(COLLECTIONS.notificationIntents, claim.intentId) : null;
          const occurrence = (currentSchedule.occurrences || []).find((item) => item?.occurrenceId === occurrenceId);
          const activeClaim = claim && !claim.releasedAt && claim.status !== "released";
          const holderId = readAssignmentCellHolderId(currentSchedule.assignments?.[occurrenceId]?.[cellKey]);
          const currentResponse = readAssignmentResponse(currentSchedule.responses?.[occurrenceId]?.[cellKey], holderId);
          if (activeClaim && owner && !shouldInvalidateOwner(owner, claim, occurrence?.startsAt, currentGeneration, currentResponse)) {
            if (claim.memberId !== memberId || owner.channel !== channel) throw httpError(409, "Another candidate invitation is already active for this vacancy.");
            return owner;
          }
          if (activeClaim && owner) await setDoc(COLLECTIONS.notificationIntents, claim.intentId, {
            replacementState: isInvitationExpired(owner, occurrence?.startsAt) ? "expired" : "obsolete",
            replacementResolvedAt: nowIso(), updatedAt: nowIso(),
          }, { merge: true });
          const nextAttempt = Math.max(0, Number(claim?.invitationAttempt || 0)) + 1;
          const intentId = replacementInvitationIntentId({ churchId, scheduleId, occurrenceId, cellKey,
            vacancyGeneration: currentGeneration, memberId, attempt: nextAttempt, hashValue });
          if (await getDoc(COLLECTIONS.notificationIntents, intentId)) throw httpError(409, "This invitation history entry already exists. Refresh the schedule before trying again.");
          const created = makeIntent(intentId, nextAttempt, currentSchedule);
          await setDoc(COLLECTIONS.notificationIntents, intentId, created, { merge: false });
          createdInvitationId = intentId;
          createdByThisRequest = true;
          await setDoc(COLLECTIONS.notificationBatches, vacancyClaimId, {
            batchId: vacancyClaimId, kind: "replacement_vacancy_claim", churchId, scheduleId,
            occurrenceId, cellKey, memberId, intentId, vacancyGeneration: currentGeneration,
            invitationAttempt: nextAttempt, createdAt: nowIso(), createdByUid: admin.user.uid,
            status: "active", expiresAt: 0, releasedAt: "",
          }, { merge: false });
          return created;
        });
      }
      return await finishSavedIntent(preparedIntent);
    } catch (error) {
      if (createdByThisRequest && createdInvitationId && createdVacancyClaimId) {
        try {
          const db = requireFirestore();
          const releasedAt = nowIso();
          if (db) {
            await db.runTransaction(async (transaction) => {
              const intentRef = db.collection(COLLECTIONS.notificationIntents).doc(createdInvitationId);
              const claimRef = db.collection(COLLECTIONS.notificationBatches).doc(createdVacancyClaimId);
              const [intentSnapshot, claimSnapshot] = await Promise.all([
                transaction.get(intentRef), transaction.get(claimRef),
              ]);
              const intent = intentSnapshot.exists ? intentSnapshot.data() : null;
              const claim = claimSnapshot.exists ? claimSnapshot.data() : null;
              if (!intent || intent.vacancyClaimId !== createdVacancyClaimId || intent.replacementState !== "preparation" ||
                  intent.providerDispatchClaimedAt || ["sending", "unknown", "sent", "review_required"].includes(intent.status)) return;
              transaction.delete(intentRef);
              if (claim?.intentId === createdInvitationId) transaction.set(claimRef,
                { status: "released", releasedAt, releaseReason: "preparation_failed" }, { merge: true });
            });
          } else {
            await runMemoryClaim(createdVacancyClaimId, async () => {
              const intent = await getDoc(COLLECTIONS.notificationIntents, createdInvitationId);
              const claim = await getDoc(COLLECTIONS.notificationBatches, createdVacancyClaimId);
              if (!intent || intent.vacancyClaimId !== createdVacancyClaimId || intent.replacementState !== "preparation" ||
                  intent.providerDispatchClaimedAt || ["sending", "unknown", "sent", "review_required"].includes(intent.status)) return;
              await deleteDoc(COLLECTIONS.notificationIntents, createdInvitationId);
              if (claim?.intentId === createdInvitationId) await setDoc(COLLECTIONS.notificationBatches, createdVacancyClaimId,
                { status: "released", releasedAt, releaseReason: "preparation_failed" }, { merge: true });
            });
          }
        } catch (cleanupError) {
          logger.warn?.("Could not release a failed replacement invitation preparation.", cleanupError);
        }
      }
      return res.status(error.statusCode || 500).json({ success: false, errorMessage: safeErrorMessage(error, "Could not prepare this replacement invitation."), ...(error?.code === "AUTH_CSRF_MISMATCH" ? { code: error.code } : {}) });
    }
  };

  const resolveReplacementInvitation = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = normalize(req.params.churchId);
      const intentId = normalize(req.params.intentId);
      const db = requireFirestore();
      const resolve = async (transaction = null) => {
        const intentRef = db?.collection(COLLECTIONS.notificationIntents).doc(intentId);
        const snapshot = transaction ? await transaction.get(intentRef) : null;
        const intent = transaction
          ? snapshot?.exists ? { intentId: snapshot.id, ...snapshot.data() } : null
          : await getDoc(COLLECTIONS.notificationIntents, intentId);
        if (!intent || intent.churchId !== churchId || intent.intentType !== "replacement_request") throw httpError(404, "Replacement invitation not found.");
        if (intent.sourceType !== "team_schedule") throw httpError(404, "Replacement invitation not found.");
        const scheduleSnapshot = transaction
          ? await transaction.get(db.collection(COLLECTIONS.teamSchedules).doc(intent.sourceId))
          : null;
        const records = transaction ? { schedule: scheduleSnapshot?.exists ? { scheduleId: scheduleSnapshot.id, ...scheduleSnapshot.data() } : null } : null;
        const { admin } = await authorizeScheduleSource(req, churchId, intent.sourceId, intent.cellKey, records);
        if (["sending", "unknown"].includes(intent.status)) throw httpError(409, "The provider outcome is active or uncertain. Review SMS delivery history before closing this invitation.");
        if (intent.replacementResolvedAt || RESOLVED_REPLACEMENT_STATES.has(intent.replacementState)) return intent;
        const resolvedAt = nowIso();
        const claimId = intent.vacancyClaimId || replacementVacancyClaimId({ churchId, scheduleId: intent.sourceId,
          occurrenceId: intent.occurrenceId, cellKey: intent.cellKey, hashValue });
        const claimRef = db?.collection(COLLECTIONS.notificationBatches).doc(claimId);
        const claimSnapshot = transaction && claimRef ? await transaction.get(claimRef) : null;
        const claim = claimSnapshot?.exists ? claimSnapshot.data() : !transaction
          ? await getDoc(COLLECTIONS.notificationBatches, claimId) : null;
        const resolved = {
          ...intent,
          replacementState: "canceled",
          replacementStateReason: "closed_by_leader",
          replacementResolvedAt: resolvedAt,
          replacementResolvedByUid: admin.user.uid,
          updatedAt: resolvedAt,
        };
        if (transaction) {
          transaction.set(intentRef, {
            replacementState: "canceled", replacementStateReason: "closed_by_leader",
            replacementResolvedAt: resolvedAt, replacementResolvedByUid: admin.user.uid, updatedAt: resolvedAt,
          }, { merge: true });
          if (claim?.intentId === intentId) transaction.set(claimRef, { releasedAt: resolvedAt, status: "released" }, { merge: true });
        } else {
          await setDoc(COLLECTIONS.notificationIntents, intentId, {
            replacementState: "canceled", replacementStateReason: "closed_by_leader",
            replacementResolvedAt: resolvedAt, replacementResolvedByUid: admin.user.uid, updatedAt: resolvedAt,
          }, { merge: true });
          if (claim?.intentId === intentId) await setDoc(COLLECTIONS.notificationBatches, claimId,
            { releasedAt: resolvedAt, status: "released" }, { merge: true });
        }
        return resolved;
      };
      const intent = db
        ? await db.runTransaction((transaction) => resolve(transaction))
        : await runMemoryClaim(intentId, () => resolve());
      return res.json({ success: true, intent: safeIntentProjection(intent) });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false, errorMessage: safeErrorMessage(error, "Could not close this replacement invitation."), ...(error?.code === "AUTH_CSRF_MISMATCH" ? { code: error.code } : {}) });
    }
  };

  const getBatchForChurch = async (batchId, churchId) => {
    const batch = await getDoc(COLLECTIONS.notificationBatches, batchId);
    if (!batch || batch.churchId !== churchId) throw httpError(404, "Message batch not found.");
    return batch;
  };

  const authorizeCustomBatch = async (req, batch) => {
    if (batch.intentType !== "custom_message" || !Array.isArray(batch.selectedMemberIds)) {
      throw httpError(404, "Message not found.");
    }
    let access = null;
    for (const memberId of batch.selectedMemberIds) {
      const member = await getDoc(COLLECTIONS.teamRosterMembers, memberId);
      if (!member || member.churchId !== batch.churchId) throw httpError(404, "Message not found.");
      access = await authorizeCustomMember(req, batch.churchId, member);
      if (access.scoped && access.admin?.user?.uid !== batch.createdByUid) throw httpError(404, "Message not found.");
    }
    return access;
  };

  const recoverCustomIntentForRead = async (batch, intent) => {
    if (!intent || intent.churchId !== batch.churchId || intent.batchId !== batch.batchId ||
        intent.sourceType !== "custom_message" || intent.intentType !== "custom_message") return intent;
    if ((intent.status === "sending" && isStaleSending(intent)) || intent.status === "unknown") {
      return markUnknownAfterInterruption(intent);
    }
    return intent;
  };

  const recoverStaleCustomBatchStatus = async (batch) => {
    const isStaleDispatch = (current) => current?.intentType === "custom_message" &&
      current.churchId === batch.churchId && current.batchId === batch.batchId &&
      current.status === "dispatching" && isStaleSending({ sendStartedAt: current.dispatchStartedAt });
    if (!isStaleDispatch(batch)) return batch;
    const recover = (current) => isStaleDispatch(current)
      ? { ...current, status: "partial", dispatchInterruptedAt: nowIso(), updatedAt: nowIso() }
      : current;
    const db = requireFirestore();
    if (db) return db.runTransaction(async (transaction) => {
      const ref = db.collection(COLLECTIONS.notificationBatches).doc(batch.batchId);
      const snapshot = await transaction.get(ref);
      const current = snapshot.exists ? { batchId: snapshot.id, ...snapshot.data() } : null;
      const next = recover(current);
      if (next !== current) transaction.set(ref, next, { merge: false });
      return next;
    });
    return runMemoryClaim(batch.batchId, async () => {
      const current = await getBatchForChurch(batch.batchId, batch.churchId);
      const next = recover(current);
      if (next !== current) await setDoc(COLLECTIONS.notificationBatches, batch.batchId, next, { merge: false });
      return next;
    });
  };

  const customBatchDetail = async (batch) => {
    const loadedIntents = await Promise.all((batch.intentIds || []).map((id) => getDoc(COLLECTIONS.notificationIntents, id)));
    const intents = await Promise.all(loadedIntents.map((intent) => recoverCustomIntentForRead(batch, intent)));
    const detailBatch = await recoverStaleCustomBatchStatus(batch);
    const intentById = new Map(intents.map((intent) => [intent?.intentId, intent]));
    const recipients = await Promise.all((batch.recipients || []).map(async (row) => {
      const intent = intentById.get(row.intentId);
      const attempt = intent?.attemptId ? await getDoc(COLLECTIONS.smsDeliveryAttempts, intent.attemptId) : null;
      const snapshot = intent?.approvalSnapshot;
      const ready = Boolean(intent && ["preview", "ready"].includes(intent.status) &&
        snapshot?.approvalVersion && Number(snapshot.expiresAt) > Date.now() && !row.exclusionReason);
      return {
        memberId: row.memberId, memberName: row.memberName,
        maskedPhoneNumber: snapshot?.phoneLast4 ? `••• ••• ${snapshot.phoneLast4}` : row.maskedPhoneNumber || "",
        destinationFingerprint: snapshot?.phoneNumberSnapshot ? destinationFingerprintFor(snapshot.phoneNumberSnapshot) : "",
        approvalBindingFingerprint: snapshot?.approvalBindingFingerprint || "",
        eligible: ready, exclusionReason: row.exclusionReason || (intent && !ready &&
          ["preview", "ready"].includes(intent.status) ? "This review expired. Prepare a new message." : ""),
        intentId: row.intentId || "", status: intent?.status || row.status || "excluded",
        attemptStatus: attempt?.status || "", attemptOutcome: attempt?.outcome || "",
        segmentCount: snapshot?.segmentCount || row.segmentCount || 0,
        approvalVersion: snapshot?.approvalVersion || "",
      };
    }));
    const eligible = recipients.filter((row) => row.eligible).length;
    return {
      batchId: detailBatch.batchId, churchId: detailBatch.churchId, intentType: "custom_message",
      status: detailBatch.status, createdAt: detailBatch.createdAt, confirmedAt: detailBatch.confirmedAt || "",
      selectedMemberIds: detailBatch.selectedMemberIds, message: detailBatch.message,
      intentIds: detailBatch.intentIds || [],
      recipients, approvalVersion: detailBatch.reviewVersion || "",
      summary: {
        selected: recipients.length, eligible,
        excluded: recipients.filter((row) => row.status === "excluded" ||
          (row.exclusionReason && ["preview", "ready"].includes(row.status))).length,
        totalSegments: recipients.filter((row) => row.eligible).reduce((total, row) => total + row.segmentCount, 0),
        sent: recipients.filter((row) => row.status === "sent").length,
        delivered: recipients.filter((row) => row.attemptStatus === "delivered").length,
        failed: recipients.filter((row) => row.status === "failed" || row.attemptStatus === "undelivered").length,
        uncertain: recipients.filter((row) => row.status === "unknown" || row.attemptOutcome === "unknown").length,
      },
    };
  };

  const prepareCustomBatch = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = normalize(req.params.churchId);
      const memberIds = [...new Set((Array.isArray(req.body?.memberIds) ? req.body.memberIds : []).map(normalize).filter(Boolean))];
      if (memberIds.length > 500) throw httpError(400, "Select 500 or fewer volunteers, then try again.");
      const text = normalize(req.body?.message);
      const message = /\bReply STOP to opt out\.?$/i.test(text) ? text : `${text} Reply STOP to opt out.`;
      const requestKey = normalize(req.body?.requestKey);
      if (!requestKey || requestKey.length > 120 || !memberIds.length || !text || text.length > 1500 || message.length > 1600) {
        throw httpError(400, "Choose volunteers and write a message of up to 1,500 characters.");
      }
      const members = await Promise.all(memberIds.map((id) => getDoc(COLLECTIONS.teamRosterMembers, id)));
      let actorUid = "";
      const accessByMemberId = new Map();
      for (const member of members) {
        if (!member || member.churchId !== churchId || member.archivedAt) throw httpError(403, "A selected volunteer is no longer available.");
        const access = await authorizeCustomMember(req, churchId, member);
        if (actorUid && actorUid !== access.admin?.user?.uid) throw httpError(403, "Team management access changed.");
        actorUid = access.admin?.user?.uid || "";
        accessByMemberId.set(member.memberId, access);
      }
      const batchId = hashValue(`${churchId}|custom-message|${requestKey}`);
      const db = requireFirestore();
      const reserve = (current) => {
        if (current) {
          if (current.churchId !== churchId || current.intentType !== "custom_message" || current.message !== message ||
              JSON.stringify(current.selectedMemberIds) !== JSON.stringify(memberIds) || current.createdByUid !== actorUid) {
            throw httpError(409, "This message request was already used for different content or recipients.");
          }
          return current;
        }
        return { batchId, churchId, intentType: "custom_message", sourceType: "custom_message",
          status: "preparing", selectedMemberIds: memberIds, message, recipients: [], intentIds: [],
          createdByUid: actorUid, createdAt: nowIso(), updatedAt: nowIso() };
      };
      const batch = db ? await db.runTransaction(async (transaction) => {
        const ref = db.collection(COLLECTIONS.notificationBatches).doc(batchId);
        const snapshot = await transaction.get(ref);
        const current = snapshot.exists ? { batchId: snapshot.id, ...snapshot.data() } : null;
        const next = reserve(current);
        if (!current) transaction.create(ref, next);
        return next;
      }) : await runMemoryClaim(batchId, async () => {
        const current = await getDoc(COLLECTIONS.notificationBatches, batchId);
        const next = reserve(current);
        if (!current) await setDoc(COLLECTIONS.notificationBatches, batchId, next, { merge: false });
        return next;
      });
      if (batch.status !== "preparing") return res.json({ success: true, batch: await customBatchDetail(batch) });
      const rows = [];
      const exclusionReasons = {
        no_mobile: "This volunteer does not have a valid mobile number.",
        consent_needed: "SMS consent is needed for this phone number.",
        opted_out: "This phone number has opted out of SMS.",
      };
      for (const member of members) {
        const id = intentIdFor(hashValue, churchId, `${batchId}|${member.memberId}`);
        const existing = await getDoc(COLLECTIONS.notificationIntents, id);
        if (!existing) {
          const intent = createNotificationIntent({ churchId, intentType: "custom_message", sourceType: "custom_message",
            sourceId: batchId, memberId: member.memberId, batchId, idempotencyKey: `${batchId}|${member.memberId}`,
            message, now: nowIso() });
          if (db) await db.runTransaction(async (transaction) => {
            const ref = db.collection(COLLECTIONS.notificationIntents).doc(id);
            if (!(await transaction.get(ref)).exists) transaction.create(ref, { intentId: id, ...intent });
          });
          else await mutateIntent(churchId, id, (current) => current ? null : { intentId: id, ...intent });
        }
        const saved = await getDoc(COLLECTIONS.notificationIntents, id);
        const reviewed = await prepareIntentReview({ intentId: id, ...saved }, {
          authorizationFingerprint: accessFingerprintFor(accessByMemberId.get(member.memberId)),
          authorizedByUid: actorUid,
        });
        rows.push({ memberId: member.memberId, memberName: [member.firstName, member.lastName].filter(Boolean).join(" ") || "Volunteer",
          intentId: reviewed.eligible ? id : "", status: reviewed.eligible ? "preview" : "excluded",
          exclusionReason: reviewed.eligible ? "" : exclusionReasons[reviewed.validated.eligibilityStatus] || "This volunteer is not currently eligible for SMS.",
          maskedPhoneNumber: reviewed.validated.phoneNumber ? `••• ••• ${reviewed.validated.phoneNumber.slice(-4)}` : "",
          segmentCount: measureSmsMessage(message).segmentCount, approvalVersion: reviewed.approvalVersion });
      }
      for (const member of members) await authorizeCustomMember(req, churchId, member);
      const updated = { ...batch, status: "prepared", recipients: rows,
        intentIds: rows.map((row) => row.intentId).filter(Boolean),
        reviewVersion: notificationBatchReviewVersion(hashValue, { batchId, selectedMemberIds: memberIds, recipients: rows }),
        preparedAt: nowIso(), updatedAt: nowIso() };
      const finalized = db ? await db.runTransaction(async (transaction) => {
        const ref = db.collection(COLLECTIONS.notificationBatches).doc(batchId);
        const snapshot = await transaction.get(ref);
        const current = snapshot.exists ? { batchId: snapshot.id, ...snapshot.data() } : null;
        if (!current || current.churchId !== churchId || current.message !== message) throw httpError(409, "This message review changed.");
        if (current.status !== "preparing") return current;
        transaction.set(ref, updated, { merge: false });
        return updated;
      }) : await runMemoryClaim(batchId, async () => {
        const current = await getBatchForChurch(batchId, churchId);
        if (current.message !== message) throw httpError(409, "This message review changed.");
        if (current.status !== "preparing") return current;
        await setDoc(COLLECTIONS.notificationBatches, batchId, updated, { merge: false });
        return updated;
      });
      return res.json({ success: true, batch: await customBatchDetail(finalized) });
    } catch (error) {
      return res.status(error.statusCode || 500).json({
        success: false,
        errorMessage: safeClientErrorMessage(error, "Could not prepare this message."),
        ...(error?.code === "AUTH_CSRF_MISMATCH" ? { code: error.code } : {}),
      });
    }
  };

  const formatBatchDetail = async (batch, { exposeMessages = true, privacySafe = false } = {}) => {
    const rows = batch.recipients || [];
    const [intents, attempts, recipients] = await Promise.all([
      queryDocs(COLLECTIONS.notificationIntents, [
        { field: "churchId", value: batch.churchId },
        { field: "batchId", value: batch.batchId },
      ], { limit: 1000 }),
      queryDocs(COLLECTIONS.smsDeliveryAttempts, [
        { field: "churchId", value: batch.churchId },
        { field: "batchId", value: batch.batchId },
      ], { limit: 2000 }),
      listChurchDocs(COLLECTIONS.teamIntakeRecipients, batch.churchId, [{ field: "formId", value: batch.formId }], 1000),
    ]);
    const intentById = new Map(intents.map((item) => [item.intentId || item.id, item]));
    const attemptByIntentId = new Map();
    for (const attempt of attempts.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))) {
      if (!attemptByIntentId.has(attempt.notificationIntentId)) attemptByIntentId.set(attempt.notificationIntentId, attempt);
    }
    const inScopeRecipients = privacySafe
      ? (await Promise.all(recipients.map(async (recipient) =>
          await isAvailabilityRecipientInFormScope({
            churchId: batch.churchId,
            formId: batch.formId,
            recipientId: recipient.recipientId || recipient.id,
            memberId: recipient.memberId,
          }) ? recipient : null,
        ))).filter(Boolean)
      : recipients;
    const recipientById = new Map(inScopeRecipients.map((recipient) => [recipient.recipientId || recipient.id, recipient]));
    const selectedMemberIds = new Set(batch.selectedMemberIds || []);
    const intakeRecipients = inScopeRecipients
      .filter((recipient) => selectedMemberIds.has(recipient.memberId))
      .map((recipient) => {
        if (privacySafe) {
          return {
            recipientId: recipient.recipientId || recipient.id,
            churchId: batch.churchId,
            formId: batch.formId,
            memberId: recipient.memberId,
            createdAt: recipient.createdAt || "",
            respondedAt: recipient.respondedAt || null,
            revokedAt: recipient.revokedAt || null,
            linkCopiedAt: recipient.linkCopiedAt || null,
          };
        }
        const {
          recipientToken,
          recipientTokenNonce,
          recipientTokenHash,
          recipientTokenCiphertext,
          createdByUid,
          linkCopiedByUid,
          ...clientRecipient
        } = recipient;
        return {
          ...clientRecipient,
          ...(createdByUid ? { createdBy: createdByUid } : {}),
          ...(linkCopiedByUid ? { linkCopiedBy: linkCopiedByUid } : {}),
        };
      });
    const formatted = rows
      .filter((row) => !privacySafe || recipientById.get(row.recipientId)?.memberId === row.memberId)
      .map((row) => {
      const intent = intentById.get(row.intentId);
      const attempt = intent?.attemptId
        ? attempts.find((item) => (item.attemptId || item.id) === intent.attemptId)
        : intent ? attemptByIntentId.get(intent.intentId || intent.id) : null;
      const recipient = recipientById.get(row.recipientId);
      const snapshot = intent?.approvalSnapshot;
      const awaitingDispatch = Boolean(intent && ["preview", "ready"].includes(intent.status) && snapshot?.approvalVersion && Number(snapshot.expiresAt) > Date.now());
      const previewEligible = awaitingDispatch;
      const previewError = row.exclusionReason || (intent && !previewEligible && ["preview", "ready"].includes(intent.status)
        ? "This review expired. Prepare and confirm a fresh message preview."
        : "");
      const exclusionReason = privacySafe && /consent|opted out|mobile number|phone number/i.test(previewError)
        ? "Not eligible for SMS."
        : previewError;
      return {
        memberId: row.memberId,
        memberName: row.memberName || "Volunteer",
        recipientId: row.recipientId || "",
        previousDeliveryStatus: row.previousDeliveryStatus || "",
        previousSentAt: row.previousSentAt || "",
        respondedAt: recipient?.respondedAt || row.respondedAt || "",
        maskedPhoneNumber: snapshot?.phoneLast4 ? `••• ••• ${snapshot.phoneLast4}` : row.maskedPhoneNumber || "",
        ...(!privacySafe ? { eligibilityStatus: row.eligibilityStatus || "" } : {}),
        eligible: Boolean(intent && previewEligible),
        exclusionReason,
        intentId: row.intentId || "",
        status: intent?.status || row.status || "excluded",
        attemptId: intent?.attemptId || "",
        attemptStatus: attempt?.status || "",
        attemptOutcome: attempt?.outcome || intent?.outcome || "",
        respondedAt: recipient?.respondedAt || "",
        segmentCount: snapshot?.segmentCount || row.segmentCount || 0,
        approvalVersion: snapshot?.approvalVersion || "",
        ...(!privacySafe ? { phoneNumberSnapshot: snapshot?.phoneNumberSnapshot || "" } : {}),
          ...(exposeMessages && intent?.approvalSnapshot
            ? { message: privacySafe ? redactPersonalizedLinks(intent.message) : redactVolunteerSecrets(intent.message) }
            : {}),
      };
      });
    const selected = privacySafe ? formatted.length : (batch.selectedMemberIds || []).length;
    const eligible = formatted.filter((row) => row.eligible).length;
    const awaitingDispatch = formatted.filter((row) => ["preview", "ready"].includes(row.status) && row.approvalVersion).length;
    const alreadySent = formatted.filter((row) => row.status === "sent" || ["accepted", "sent", "delivered"].includes(row.attemptStatus)).length;
    const segments = formatted.filter((row) => ["preview", "ready"].includes(row.status) && row.approvalVersion).reduce((sum, row) => sum + Number(row.segmentCount || 0), 0);
    const reviewVersion = batch.reviewVersion || hashValue(JSON.stringify({
      batchId: batch.batchId,
      selectedMemberIds: batch.selectedMemberIds || [],
      recipients: formatted.map(({ intentId, approvalVersion, segmentCount, status }) => ({ intentId, approvalVersion, segmentCount, status })),
    }));
    return {
      batchId: batch.batchId,
      churchId: batch.churchId,
      formId: batch.formId,
      intentType: batch.intentType,
      audienceType: batch.audienceType || (batch.intentType === "availability_reminder" ? "reminder" : "first"),
      reminderRound: batch.reminderRound || 0,
      status: batch.status,
      selectedMemberIds: privacySafe ? formatted.map((row) => row.memberId) : batch.selectedMemberIds || [],
      intentIds: privacySafe ? formatted.map((row) => row.intentId).filter(Boolean) : batch.intentIds || [],
      recipients: formatted,
      intakeRecipients,
      approvalVersion: reviewVersion,
      createdAt: batch.createdAt,
      updatedAt: batch.updatedAt,
      summary: {
        requested: selected,
        selected,
        eligible,
        awaitingDispatch,
        alreadySent,
        excluded: Math.max(0, selected - eligible - alreadySent),
        totalSegments: segments,
        sent: alreadySent,
        delivered: formatted.filter((row) => row.attemptStatus === "delivered").length,
        failed: formatted.filter((row) => ["failed", "undelivered"].includes(row.attemptStatus) || row.status === "failed").length,
        uncertain: formatted.filter((row) => row.status === "unknown" || row.attemptOutcome === "unknown").length,
        responded: formatted.filter((row) => row.respondedAt).length,
        waiting: formatted.filter((row) => ["accepted", "sent", "delivered"].includes(row.attemptStatus) && !row.respondedAt).length,
        optedOut: privacySafe ? 0 : formatted.filter((row) => row.eligibilityStatus === "opted_out").length,
      },
    };
  };

  const scheduleInitialIntentIdFor = (churchId, scheduleId, memberId) =>
    intentIdFor(hashValue, churchId, scheduleInitialSmsIdempotencyKey(scheduleId, memberId));

  const scheduleInitialDeliveryState = (intent, attempt, acceptedAttempt, now = new Date()) => {
    if (!intent) return "first_send";
    if (intent.providerAcceptedAttemptId || intent.status === "sent" || hasConfirmedSmsEvidence(attempt) || hasConfirmedSmsEvidence(acceptedAttempt)) return "accepted";
    if (intent.status === "review_required") return "review_required";
    const automaticRetryCount = Number(intent.automaticRetryCount || 0);
    const retryWindowStartedAt = Date.parse(intent.automaticRetryWindowStartedAt || intent.createdAt || attempt?.createdAt || "");
    const retryWindowExpired = Number.isFinite(retryWindowStartedAt) &&
      now.getTime() - retryWindowStartedAt > AUTOMATIC_SCHEDULE_SMS_RETRY_WINDOW_MS;
    if (intent.status === "retryable_failure" || attempt?.retryableFailure === true) {
      if (automaticRetryCount >= AUTOMATIC_SCHEDULE_SMS_MAX_ATTEMPTS || retryWindowExpired) return "review_required";
      const retryAt = Date.parse(intent.automaticRetryAt || "");
      return Number.isFinite(retryAt) && retryAt > now.getTime() ? "retryable_waiting" : "retryable";
    }
    if (intent.status === "sending" || intent.status === "unknown" || intent.outcome === "unknown" ||
        attempt?.outcome === "unknown" || acceptedAttempt?.outcome === "unknown") {
      if (intent.status === "sending" && attempt?.providerCallStarted === false) {
        const startedAt = Date.parse(intent.sendStartedAt || attempt.createdAt || "");
        if (Number.isFinite(startedAt) && now.getTime() - startedAt >= NOTIFICATION_SEND_STALE_AFTER_MS) {
          return "interrupted_before_provider";
        }
      }
      return "uncertain";
    }
    if (intent.providerDispatchClaimedAt) return "uncertain";
    if (attempt?.status === "pending") {
      if (attempt.providerCallStarted === false) {
        const startedAt = Date.parse(intent.sendStartedAt || attempt.createdAt || "");
        if (Number.isFinite(startedAt) && now.getTime() - startedAt >= NOTIFICATION_SEND_STALE_AFTER_MS) {
          return "interrupted_before_provider";
        }
      }
      return "uncertain";
    }
    if (intent.status === "suppressed") return "handled";
    if (intent.status === "failed" && ["failed", "not_sent"].includes(intent.outcome || attempt?.outcome)) return "failed";
    if (["preview", "ready"].includes(intent.status)) return "first_send";
    return "uncertain";
  };

  const scheduleInitialBatchDetail = async (batch, { privacySafe = false } = {}) => {
    const [intents, attempts] = await Promise.all([
      queryDocs(COLLECTIONS.notificationIntents, [
        { field: "churchId", value: batch.churchId },
        { field: "batchId", value: batch.batchId },
      ], { limit: 1000 }),
      queryDocs(COLLECTIONS.smsDeliveryAttempts, [
        { field: "churchId", value: batch.churchId },
        { field: "batchId", value: batch.batchId },
      ], { limit: 2000 }),
    ]);
    const intentById = new Map(intents.map((intent) => [intent.intentId || intent.id, intent]));
    const attemptById = new Map(attempts.map((attempt) => [attempt.attemptId || attempt.id, attempt]));
    const recipients = (batch.recipients || []).map((row) => {
      const intent = intentById.get(row.intentId);
      const attempt = intent?.attemptId ? attemptById.get(intent.attemptId) : null;
      const snapshot = intent?.approvalSnapshot;
      const approvedRecipient = (batch.approval?.recipients || []).find((item) => item.intentId === row.intentId);
      const { message: storedMessage, ...safeRow } = row;
      delete safeRow.phoneNumberSnapshot;
      const activeApproval = ["approved", "dispatching"].includes(batch.status) &&
        approvedRecipient?.approvalVersion === snapshot?.approvalVersion;
      const message = activeApproval
        ? approvedRecipient.message
        : intent?.approvalSnapshot ? intent.message : storedMessage;
      const awaitingDispatch = Boolean(intent && ["preview", "ready"].includes(intent.status) && snapshot?.approvalVersion &&
        (activeApproval || Number(snapshot.expiresAt) > Date.now()));
      const stale = Boolean(row.sourceStale || (snapshot && row.sourceFingerprint && snapshot.sourceFingerprint !== row.sourceFingerprint));
      const previewError = row.exclusionReason || (stale
        ? "Assignments changed after this review. Review the current schedule again."
        : intent && !awaitingDispatch && ["preview", "ready"].includes(intent.status)
          ? snapshot?.approvalVersion ? "This review expired. Review the current schedule again." : "This message changed after approval. Review the current schedule again."
          : "");
      return {
        ...safeRow,
        eligible: Boolean(awaitingDispatch && !stale),
        eligibilityStatus: privacySafe && row.eligibilityStatus === "opted_out" ? "" : row.eligibilityStatus || "",
        exclusionReason: privacySafe && /opted out/i.test(previewError)
          ? "Not eligible for SMS."
          : previewError,
        status: intent?.status || row.status || "excluded",
        attemptId: intent?.attemptId || "",
        attemptStatus: attempt?.status || "",
        attemptOutcome: attempt?.outcome || intent?.outcome || "",
        segmentCount: snapshot?.segmentCount || row.segmentCount || 0,
        approvalVersion: snapshot?.approvalVersion || "",
        maskedPhoneNumber: snapshot?.phoneLast4 ? `••• ••• ${snapshot.phoneLast4}` : row.maskedPhoneNumber || "",
        ...(!privacySafe ? { phoneNumberSnapshot: snapshot?.phoneNumberSnapshot || "" } : {}),
        ...(message !== undefined ? { message: privacySafe ? redactPersonalizedLinks(message) : redactVolunteerSecrets(message) } : {}),
      };
    });
    const selected = (batch.selectedMemberIds || []).length;
    const accepted = recipients.filter((row) => row.status === "sent" || ["accepted", "sent", "delivered", "undelivered"].includes(row.attemptStatus) || row.attemptOutcome === "confirmed").length;
    const failed = recipients.filter((row) => row.status === "failed").length;
    const uncertain = recipients.filter((row) => row.status === "unknown" || row.attemptOutcome === "unknown").length;
    const sending = recipients.filter((row) => row.status === "sending").length;
    const awaiting = recipients.filter((row) => row.eligible && ["preview", "ready"].includes(row.status)).length;
    const delivered = recipients.filter((row) => row.attemptStatus === "delivered").length;
    return {
      batchId: batch.batchId,
      churchId: batch.churchId,
      scheduleId: batch.scheduleId,
      intentType: "schedule_initial_notification",
      status: batch.status,
      selectedMemberIds: batch.selectedMemberIds || [],
      intentIds: batch.intentIds || [],
      recipients,
      privacySafe: Boolean(privacySafe),
      approvalVersion: batch.reviewVersion || "",
      createdAt: batch.createdAt,
      updatedAt: batch.updatedAt,
      summary: {
        requested: selected,
        selected,
        eligible: awaiting,
        awaitingDispatch: awaiting,
        awaitingExecution: ["approved", "dispatching"].includes(batch.status) ? awaiting : 0,
        sending,
        alreadySent: accepted,
        excluded: Math.max(0, recipients.length - awaiting - sending - accepted - failed - uncertain),
        totalSegments: awaiting ? recipients.filter((row) => row.eligible).reduce((sum, row) => sum + Number(row.segmentCount || 0), 0) : 0,
        sent: accepted,
        delivered,
        failed,
        uncertain,
        optedOut: privacySafe ? 0 : recipients.filter((row) => row.eligibilityStatus === "opted_out").length,
      },
    };
  };

  const getScheduleInitialSmsRecipients = async (req, res) => {
    try {
      const churchId = normalize(req.params.churchId);
      const scheduleId = normalize(req.params.scheduleId);
      const access = await authorizeScheduleSource(req, churchId, scheduleId);
      const schedule = access.schedule;
      if (schedule.archivedAt) throw httpError(404, "Schedule not found.");
      const batchId = scheduleInitialBatchIdFor(hashValue, churchId, scheduleId);
      const [baseRows, existingBatch] = await Promise.all([
        prepareScheduleInitialSmsRecipients({ churchId, schedule }),
        getDoc(COLLECTIONS.notificationBatches, batchId),
      ]);
      if (existingBatch && (existingBatch.churchId !== churchId || existingBatch.scheduleId !== scheduleId || existingBatch.intentType !== "schedule_initial_notification")) {
        throw httpError(404, "Message batch not found.");
      }
      const recipients = await mapWithConcurrency(baseRows, 8, async (row) => {
        const intentId = scheduleInitialIntentIdFor(churchId, scheduleId, row.memberId);
        const intent = await getDoc(COLLECTIONS.notificationIntents, intentId);
        if (intent && (intent.churchId !== churchId || intent.sourceType !== "team_schedule" || intent.sourceId !== scheduleId || intent.memberId !== row.memberId || intent.idempotencyKey !== scheduleInitialSmsIdempotencyKey(scheduleId, row.memberId))) {
          throw httpError(404, "Message history is unavailable.");
        }
        const attempt = intent?.attemptId ? await getDoc(COLLECTIONS.smsDeliveryAttempts, intent.attemptId) : null;
        const acceptedAttempt = intent?.providerAcceptedAttemptId
          ? await getDoc(COLLECTIONS.smsDeliveryAttempts, intent.providerAcceptedAttemptId)
          : null;
        const deliveryState = scheduleInitialDeliveryState(intent, attempt, acceptedAttempt);
        const exclusionReason = deliveryState === "accepted"
          ? "Already sent for this schedule."
          : deliveryState === "uncertain"
            ? "A previous send is active or its provider outcome is uncertain."
            : deliveryState === "handled"
              ? "This schedule message was already handled."
              : row.exclusionReason;
        const safeExclusionReason = access.scoped && /opted out/i.test(exclusionReason || "")
          ? "Not eligible for SMS."
          : exclusionReason || "";
        return {
          memberId: row.memberId,
          memberName: row.memberName,
          assignments: row.assignments,
          exclusionKind: row.exclusionKind || "",
          eligibilityStatus: access.scoped && row.eligibilityStatus === "opted_out" ? "" : row.eligibilityStatus || "",
          eligible: Boolean(row.eligible && ["first_send", "failed"].includes(deliveryState)),
          exclusionReason: safeExclusionReason,
          previousDeliveryStatus: deliveryState,
          status: intent?.status || (row.eligible ? "preview" : "excluded"),
          intentId: intent && deliveryState !== "accepted" && deliveryState !== "uncertain" ? intentId : "",
          segmentCount: intent?.approvalSnapshot?.segmentCount || 0,
          ...(access.scoped ? {} : { phoneNumberSnapshot: row.phoneNumber || "" }),
          maskedPhoneNumber: row.phoneNumber ? `••• ••• ${row.phoneNumber.slice(-4)}` : "",
        };
      });
      const selectedMemberIds = new Set(existingBatch?.selectedMemberIds || []);
      const currentBatch = existingBatch?.approval &&
        ["approved", "dispatching", "complete", "partial", "paused"].includes(existingBatch.status)
        ? await scheduleInitialBatchDetail(existingBatch, { privacySafe: access.scoped })
        : null;
      return res.json({
        success: true,
        historyComplete: true,
          dispatchEnabled: isScheduleBulkDispatchReady(),
          dispatchReadinessMessage: isScheduleBulkDispatchReady()
            ? ""
            : scheduleSmsDispatchConfig.readinessMessage || "Bulk schedule SMS requires Firestore and explicit server-side readiness configuration.",
        privacySafe: Boolean(access.scoped),
        hasPreparedSelection: Boolean(existingBatch),
        scheduleId,
        published: schedule.published !== false,
        batchId,
        currentBatch,
        recentBatches: (existingBatch?.approvalHistory || []).map((entry) => ({
          reviewVersion: entry.reviewVersion || "",
          approvedAt: entry.approvedAt || "",
          status: entry.status || "partial",
          selected: Number(entry.selected || entry.recipientCount || 0),
          summary: {
            accepted: Number(entry.summary?.accepted || 0),
            delivered: Number(entry.summary?.delivered || 0),
            failed: Number(entry.summary?.failed || 0),
            uncertain: Number(entry.summary?.uncertain || 0),
            awaiting: Number(entry.summary?.awaiting || 0),
            excluded: Number(entry.summary?.excluded || 0),
          },
        })),
        selectedMemberIds: recipients.filter((row) => row.eligible && selectedMemberIds.has(row.memberId)).map((row) => row.memberId),
        recipients,
        summary: {
          assigned: recipients.filter((row) => row.exclusionKind !== "guest").length,
          total: recipients.length,
          eligible: recipients.filter((row) => row.eligible).length,
          alreadySent: recipients.filter((row) => row.previousDeliveryStatus === "accepted").length,
          failed: recipients.filter((row) => row.previousDeliveryStatus === "failed").length,
          uncertain: recipients.filter((row) => row.previousDeliveryStatus === "uncertain").length,
          ineligible: recipients.filter((row) => !row.eligible && !["accepted", "uncertain"].includes(row.previousDeliveryStatus) && !row.exclusionKind).length,
          missingConsent: recipients.filter((row) => !row.exclusionKind && row.eligibilityStatus === "consent_needed").length,
          optedOut: access.scoped ? 0 : recipients.filter((row) => !row.exclusionKind && row.eligibilityStatus === "opted_out").length,
          missingPhone: recipients.filter((row) => !row.exclusionKind && row.eligibilityStatus === "no_mobile").length,
        },
      });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false, errorMessage: safeErrorMessage(error, "Could not load schedule SMS recipients."), ...(error?.code === "AUTH_CSRF_MISMATCH" ? { code: error.code } : {}) });
    }
  };

  const reserveScheduleInitialBatch = async ({ churchId, scheduleId, batchId, actorUid, selectedMemberIds }) => {
    const db = requireFirestore();
    const createNext = (existing, schedule) => {
      if (!schedule || schedule.churchId !== churchId || schedule.archivedAt) throw httpError(404, "Schedule not found.");
      if (schedule.published === false) throw httpError(409, "Publish this schedule before reviewing SMS recipients.");
      if (existing && (existing.churchId !== churchId || existing.scheduleId !== scheduleId || existing.intentType !== "schedule_initial_notification")) {
        throw httpError(409, "This message batch belongs to a different schedule.");
      }
      if (["approved", "dispatching"].includes(existing?.status)) {
        throw httpError(409, "An approved schedule batch is already active. Open its progress before preparing another review.");
      }
      const now = nowIso();
      const approvalHistory = existing?.approval
        ? [...(existing.approvalHistory || []), (() => {
            const recipients = existing.recipients || [];
            const accepted = recipients.filter((row) => row.status === "sent" ||
              ["accepted", "sent", "delivered", "undelivered"].includes(row.attemptStatus) || row.attemptOutcome === "confirmed").length;
            const delivered = recipients.filter((row) => row.attemptStatus === "delivered").length;
            const failed = recipients.filter((row) => row.status === "failed").length;
            const uncertain = recipients.filter((row) => row.status === "unknown" || row.attemptOutcome === "unknown").length;
            const awaiting = recipients.filter((row) => ["preview", "ready", "sending"].includes(row.status)).length;
            const selected = Number(existing.selectedMemberIds?.length || existing.approval.recipients?.length || 0);
            return {
              reviewVersion: existing.approval.reviewVersion,
              approvedAt: existing.approval.approvedAt,
              status: existing.status,
              selected,
              summary: {
                accepted, delivered, failed, uncertain, awaiting,
                excluded: Math.max(0, selected - accepted - failed - uncertain - awaiting),
              },
            };
          })()].slice(-10)
        : existing?.approvalHistory || [];
      const next = {
        ...(existing || {}),
        batchId,
        churchId,
        scheduleId,
        sourceType: "team_schedule",
        intentType: "schedule_initial_notification",
        event: "initial",
        status: "preparing",
        selectedMemberIds,
        recipients: [],
        intentIds: [],
        reviewGeneration: Number(existing?.reviewGeneration || 0) + 1,
        approvalHistory,
        createdAt: existing?.createdAt || now,
        createdByUid: existing?.createdByUid || actorUid,
        updatedAt: now,
      };
      delete next.approval;
      delete next.approvedByUid;
      delete next.approvedAt;
      delete next.approvedReviewVersion;
      delete next.dispatchOwnerToken;
      delete next.dispatchLeaseExpiresAt;
      delete next.dispatchHeartbeatAt;
      return next;
    };
    if (db) {
      return db.runTransaction(async (transaction) => {
        const batchRef = db.collection(COLLECTIONS.notificationBatches).doc(batchId);
        const scheduleRef = db.collection(COLLECTIONS.teamSchedules).doc(scheduleId);
        const [batchSnapshot, scheduleSnapshot] = await Promise.all([
          transaction.get(batchRef), transaction.get(scheduleRef),
        ]);
        const existing = batchSnapshot.exists ? { batchId: batchSnapshot.id, ...batchSnapshot.data() } : null;
        const schedule = scheduleSnapshot.exists ? { scheduleId: scheduleSnapshot.id, ...scheduleSnapshot.data() } : null;
        const next = createNext(existing, schedule);
        transaction.set(batchRef, next, { merge: false });
        return next;
      });
    }
    return runMemoryClaim(batchId, async () => {
      const [existing, schedule] = await Promise.all([
        getDoc(COLLECTIONS.notificationBatches, batchId), getDoc(COLLECTIONS.teamSchedules, scheduleId),
      ]);
      const next = createNext(existing, schedule);
      await setDoc(COLLECTIONS.notificationBatches, batchId, next, { merge: false });
      return next;
    });
  };

  const prepareScheduleInitialSmsBatch = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = normalize(req.params.churchId);
      const scheduleId = normalize(req.params.scheduleId);
      if (automaticSendsDisabled !== true) throw httpError(403, "Notification sends are disabled by the server.");
      const selectedMemberIds = [...new Set((Array.isArray(req.body?.memberIds) ? req.body.memberIds : []).map(normalize).filter(Boolean))];
      if (!selectedMemberIds.length) throw httpError(400, "Choose at least one eligible volunteer.");
      if (selectedMemberIds.length > 500) throw httpError(400, "Review at most 500 volunteers at a time.");
      const access = await authorizeScheduleSource(req, churchId, scheduleId);
      const schedule = access.schedule;
      if (schedule.archivedAt) throw httpError(404, "Schedule not found.");
      if (schedule.published === false) throw httpError(409, "Publish this schedule before reviewing SMS recipients.");
      const actorUid = access.admin?.user?.uid || "";
      const authorizationFingerprint = accessFingerprintFor({ ...access, schedule });
      const baseRows = await prepareScheduleInitialSmsRecipients({ churchId, schedule });
      const baseByMemberId = new Map(baseRows.map((row) => [row.memberId, row]));
      if (selectedMemberIds.some((memberId) => !baseByMemberId.has(memberId))) {
        throw httpError(409, "A selected volunteer is no longer assigned to this schedule. Refresh the recipient list.");
      }
      const batchId = scheduleInitialBatchIdFor(hashValue, churchId, scheduleId);
      const batch = await reserveScheduleInitialBatch({ churchId, scheduleId, batchId, actorUid, selectedMemberIds });
      const recipients = await mapWithConcurrency(selectedMemberIds, 8, async (memberId) => {
        const row = baseByMemberId.get(memberId);
        const intentId = scheduleInitialIntentIdFor(churchId, scheduleId, memberId);
        const current = await getDoc(COLLECTIONS.notificationIntents, intentId);
        const attempt = current?.attemptId ? await getDoc(COLLECTIONS.smsDeliveryAttempts, current.attemptId) : null;
        const acceptedAttempt = current?.providerAcceptedAttemptId
          ? await getDoc(COLLECTIONS.smsDeliveryAttempts, current.providerAcceptedAttemptId)
          : null;
        const deliveryState = scheduleInitialDeliveryState(current, attempt, acceptedAttempt);
        const blockedReason = deliveryState === "accepted"
          ? "Already sent for this schedule."
          : deliveryState === "uncertain"
            ? "A previous send is active or its provider outcome is uncertain."
            : deliveryState === "handled"
              ? "This schedule message was already handled."
              : "";
        const batchRow = {
          memberId,
          memberName: row.memberName,
          assignments: row.assignments,
          exclusionKind: row.exclusionKind || "",
          eligibilityStatus: row.eligibilityStatus || "",
          status: "excluded",
          eligible: false,
          exclusionReason: blockedReason || row.exclusionReason || "",
          intentId: "",
          segmentCount: 0,
          maskedPhoneNumber: row.phoneNumber ? `••• ••• ${row.phoneNumber.slice(-4)}` : "",
          ...(!access.scoped ? { phoneNumberSnapshot: row.phoneNumber || "" } : {}),
        };
        if (!row.eligible || !["first_send", "interrupted_before_provider", "retryable", "retryable_waiting", "review_required", "failed"].includes(deliveryState)) {
          return batchRow;
        }
        const context = await resolveScheduleNotificationContext({ churchId, sourceType: "team_schedule", sourceId: scheduleId, memberId, intentType: "schedule_initial_notification" }, { preparePersonalAccess: true }) || {};
        const preparedMessage = buildScheduleInitialSmsMessage({ churchName: context.church?.name, assignments: context.assignments, responseUrl: context.responseUrl, timeZone: context.serviceTimeZone, schedule: context.schedule });
        let intent;
        if (current) {
          if (current.churchId !== churchId || current.sourceType !== "team_schedule" || current.sourceId !== scheduleId || current.memberId !== memberId || current.idempotencyKey !== scheduleInitialSmsIdempotencyKey(scheduleId, memberId)) {
            throw httpError(409, "The saved schedule message identity is inconsistent. Review message history before retrying.");
          }
          const adopted = await mutateIntent(churchId, intentId, (latest, latestAttempt) => {
            if (!latest || latest.churchId !== churchId || latest.sourceId !== scheduleId || latest.memberId !== memberId ||
                !["preview", "ready", "failed", "retryable_failure", "review_required"].includes(latest.status) &&
                  !(latest.status === "sending" && latestAttempt?.providerCallStarted === false &&
                    Date.now() - Date.parse(latest.sendStartedAt || latestAttempt.createdAt || "") >= NOTIFICATION_SEND_STALE_AFTER_MS) ||
                latest.providerAcceptedAttemptId ||
                hasConfirmedSmsEvidence(latestAttempt) || latestAttempt?.outcome === "unknown") return null;
            return {
              batchId,
              status: ["failed", "retryable_failure", "review_required", "sending"].includes(latest.status) ? "ready" : latest.status,
              approvalSnapshot: null,
              automaticAuthorization: null,
              automaticRetryAt: null,
              message: preparedMessage,
              updatedAt: nowIso(),
            };
          });
          if (adopted?.batchId !== batchId || !["preview", "ready"].includes(adopted.status)) {
            batchRow.exclusionReason = "The prior message changed while it was being reviewed. Refresh and try again.";
            return batchRow;
          }
          intent = adopted;
        } else {
          const key = scheduleInitialSmsIdempotencyKey(scheduleId, memberId);
          const draft = createNotificationIntent({
            churchId,
            intentType: "schedule_initial_notification",
            sourceType: "team_schedule",
            sourceId: scheduleId,
            memberId,
            batchId,
            idempotencyKey: key,
            message: preparedMessage,
            now: nowIso(),
          });
          const saved = await mutateIntent(churchId, intentId, (latest) => latest ? null : { intentId, ...draft });
          if (!saved || saved.intentId !== intentId || saved.idempotencyKey !== key) throw httpError(409, "The schedule message changed while it was being prepared. Review the recipients again.");
          intent = saved;
        }
        const reviewed = await prepareIntentReview(intent, { authorizationFingerprint });
        batchRow.intentId = reviewed.eligible ? intentId : "";
        batchRow.status = reviewed.eligible ? reviewed.intent.status : "excluded";
        batchRow.eligible = reviewed.eligible;
        batchRow.exclusionReason = reviewed.eligible
          ? ""
          : {
              no_mobile: "No valid mobile number.",
              consent_needed: "SMS consent is needed for this phone number.",
              opted_out: "This phone number opted out of SMS.",
            }[reviewed.validated.eligibilityStatus] || "This volunteer is not currently eligible for SMS.";
        batchRow.segmentCount = measureSmsMessage(reviewed.validated.message).segmentCount;
        batchRow.approvalVersion = reviewed.approvalVersion;
        batchRow.sourceFingerprint = reviewed.validated.sourceFingerprint;
        batchRow.message = access.scoped ? redactPersonalizedLinks(reviewed.validated.message) : redactVolunteerSecrets(reviewed.validated.message);
        return batchRow;
      });
      const intentIds = recipients.filter((row) => row.eligible && row.intentId).map((row) => row.intentId);
      const latestAccess = await authorizeScheduleSource(req, churchId, scheduleId);
      if (accessFingerprintFor({ ...latestAccess, schedule: latestAccess.schedule }) !== authorizationFingerprint) {
        throw httpError(409, "Team permissions changed while messages were being prepared. Review the messages again.");
      }
      await mapWithConcurrency(intentIds, 8, async (intentId) => {
        const intent = await getDoc(COLLECTIONS.notificationIntents, intentId);
        if (!intent?.approvalSnapshot?.approvalVersion) throw httpError(409, "A message preview changed during preparation. Review the messages again.");
        const validated = await validateIntent(intent, { requireConsent: false, responseUrlOverride: intent.approvalSnapshot.responseUrl || "" });
        validated.availabilityAccessFingerprint = authorizationFingerprint;
        if (!reviewStillMatches(intent, validated, intent.approvalSnapshot.approvalVersion, authorizationFingerprint)) {
          throw httpError(409, "Assignments, consent, or the message changed during preparation. Review the messages again.");
        }
      });
      const prepared = {
        ...batch,
        status: "prepared",
        selectedMemberIds,
        recipients,
        intentIds,
        reviewVersion: notificationBatchReviewVersion(hashValue, { batchId, selectedMemberIds, recipients }),
        preparedAt: nowIso(),
        updatedAt: nowIso(),
      };
      const db = requireFirestore();
      if (db) {
        await db.runTransaction(async (transaction) => {
          const ref = db.collection(COLLECTIONS.notificationBatches).doc(batchId);
          const [latestSnapshot, scheduleSnapshot] = await Promise.all([
            transaction.get(ref), transaction.get(db.collection(COLLECTIONS.teamSchedules).doc(scheduleId)),
          ]);
          const latest = latestSnapshot.exists ? latestSnapshot.data() : null;
          const currentSchedule = scheduleSnapshot.exists ? scheduleSnapshot.data() : null;
          if (!latest || latest.churchId !== churchId || latest.reviewGeneration !== batch.reviewGeneration || latest.status !== "preparing") {
            throw httpError(409, "Another review replaced this schedule batch. Review the current messages.");
          }
          if (!currentSchedule || currentSchedule.churchId !== churchId || currentSchedule.archivedAt || currentSchedule.published === false) {
            throw httpError(409, "This schedule is no longer published and available for SMS review.");
          }
          transaction.set(ref, prepared, { merge: false });
        });
      } else {
        await runMemoryClaim(batchId, async () => {
          const latest = await getDoc(COLLECTIONS.notificationBatches, batchId);
          const currentSchedule = await getDoc(COLLECTIONS.teamSchedules, scheduleId);
          if (!latest || latest.churchId !== churchId || latest.reviewGeneration !== batch.reviewGeneration || latest.status !== "preparing") {
            throw httpError(409, "Another review replaced this schedule batch. Review the current messages.");
          }
          if (!currentSchedule || currentSchedule.churchId !== churchId || currentSchedule.archivedAt || currentSchedule.published === false) {
            throw httpError(409, "This schedule is no longer published and available for SMS review.");
          }
          await setDoc(COLLECTIONS.notificationBatches, batchId, prepared, { merge: false });
        });
      }
      return res.json({ success: true, privacySafe: Boolean(access.scoped), batch: await scheduleInitialBatchDetail(prepared, { privacySafe: access.scoped }) });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false, errorMessage: safeErrorMessage(error, "Could not prepare schedule SMS."), ...(error?.code === "AUTH_CSRF_MISMATCH" ? { code: error.code } : {}) });
    }
  };

  const approvedRecipientSnapshot = (row, intent) => ({
    memberId: row.memberId,
    memberName: row.memberName,
    assignments: row.assignments || [],
    intentId: row.intentId || "",
    status: intent ? "preview" : "excluded",
    eligible: Boolean(intent),
    exclusionReason: intent ? "" : row.exclusionReason || "Not eligible for SMS.",
    approvalVersion: intent?.approvalSnapshot?.approvalVersion || "",
    sourceFingerprint: intent?.approvalSnapshot?.sourceFingerprint || "",
    segmentCount: Number(intent?.approvalSnapshot?.segmentCount || row.segmentCount || 0),
    maskedPhoneNumber: row.maskedPhoneNumber || "",
    ...(intent ? { message: intent.message } : {}),
    ...(intent?.approvalSnapshot?.phoneNumberSnapshot
      ? { phoneNumberSnapshot: intent.approvalSnapshot.phoneNumberSnapshot }
      : {}),
  });

  const readAndValidateScheduleApprovalRecipients = async (batch, authorizationFingerprint) => {
    const rows = await mapWithConcurrency(batch.recipients || [], 8, async (row) => {
      if (!row.intentId) return approvedRecipientSnapshot(row, null);
      const intent = await getDoc(COLLECTIONS.notificationIntents, row.intentId);
      if (!intent || intent.churchId !== batch.churchId || intent.batchId !== batch.batchId ||
          intent.sourceType !== "team_schedule" || intent.sourceId !== batch.scheduleId ||
          intent.memberId !== row.memberId || !["preview", "ready"].includes(intent.status) ||
          row.approvalVersion !== intent.approvalSnapshot?.approvalVersion ||
          Number(intent.approvalSnapshot?.expiresAt || 0) <= Date.now()) {
        throw httpError(409, "A reviewed message changed or expired. Review the current schedule messages again.");
      }
      const validated = await validateIntent(intent, {
        requireConsent: false,
        responseUrlOverride: intent.approvalSnapshot?.responseUrl || "",
      });
      validated.availabilityAccessFingerprint = authorizationFingerprint;
      if (!reviewStillMatches(intent, validated, row.approvalVersion, authorizationFingerprint)) {
        throw httpError(409, "Assignments, consent, or permissions changed. Review the current schedule messages again.");
      }
      return approvedRecipientSnapshot(row, intent);
    });
    if (rows.some((row) => row.intentId && !row.approvalVersion)) {
      throw httpError(409, "A selected message is no longer available for approval.");
    }
    return rows;
  };

  const reserveAvailabilityBatch = async ({ churchId, formId, intentType, audienceType, batchId, actorUid, selectedMemberIds }) => {
    const db = requireFirestore();
    const createBatch = () => ({
      batchId, churchId, formId, intentType, audienceType, reminderRound: 0,
      status: "preparing", selectedMemberIds, recipients: [], intentIds: [],
      createdAt: nowIso(), createdByUid: actorUid, updatedAt: nowIso(),
    });
    if (db) {
      return db.runTransaction(async (transaction) => {
        const batchRef = db.collection(COLLECTIONS.notificationBatches).doc(batchId);
        const [batchSnapshot, formSnapshot] = await Promise.all([
          transaction.get(batchRef),
          transaction.get(db.collection(COLLECTIONS.teamIntakeForms).doc(formId)),
        ]);
        if (batchSnapshot.exists) {
          const existing = { batchId: batchSnapshot.id, ...batchSnapshot.data() };
          if (existing.churchId !== churchId || existing.formId !== formId || existing.intentType !== intentType ||
              normalizeAvailabilityAudience(existing.audienceType, existing.intentType) !== audienceType) {
            throw httpError(409, "This batch key was already used for a different request.");
          }
          if (JSON.stringify(existing.selectedMemberIds || []) !== JSON.stringify(selectedMemberIds)) throw httpError(409, "This batch key was already used with a different recipient selection.");
          return existing;
        }
        const form = formSnapshot.exists ? { formId: formSnapshot.id, ...formSnapshot.data() } : null;
        if (!form || form.churchId !== churchId || form.archivedAt || !form.active || formResponseDeadlinePassed(form)) {
          throw httpError(409, "This intake form is closed or its response deadline has passed.");
        }
        if (!hasPersonalizedIntakeResponseFields(form.enabledFields, form.availabilityOccurrences)) {
          throw httpError(409, "This intake form has no response fields for an existing volunteer.");
        }
        const batch = createBatch();
        transaction.create(batchRef, batch);
        return batch;
      });
    }
    return runMemoryClaim(batchId, async () => {
      const existing = await getDoc(COLLECTIONS.notificationBatches, batchId);
      if (existing) {
        if (existing.churchId !== churchId || existing.formId !== formId || existing.intentType !== intentType ||
            normalizeAvailabilityAudience(existing.audienceType, existing.intentType) !== audienceType) throw httpError(409, "This batch key was already used for a different request.");
        if (JSON.stringify(existing.selectedMemberIds || []) !== JSON.stringify(selectedMemberIds)) throw httpError(409, "This batch key was already used with a different recipient selection.");
        return existing;
      }
      const form = await getDoc(COLLECTIONS.teamIntakeForms, formId);
      if (!form || form.churchId !== churchId || form.archivedAt || !form.active || formResponseDeadlinePassed(form)) throw httpError(409, "This intake form is closed or its response deadline has passed.");
      if (!hasPersonalizedIntakeResponseFields(form.enabledFields, form.availabilityOccurrences)) throw httpError(409, "This intake form has no response fields for an existing volunteer.");
      const batch = createBatch();
      await setDoc(COLLECTIONS.notificationBatches, batchId, batch, { merge: false });
      return batch;
    });
  };

  const getAvailabilityRequestHistory = async ({ churchId, formId, recipientId, excludeIntentId = "" }) => {
    if (!recipientId) return { status: "", lastSentAt: "", initialAcceptedAt: "", reminderAcceptedAt: "",
      hasPriorAttempt: false, hasAcceptedRequest: false, hasAcceptedInitialRequest: false,
      hasAcceptedReminder: false, hasUncertainRequest: false, hasUncertainInitialRequest: false,
      hasUncertainReminder: false, hasAcceptedInitialSmsRequest: false, hasUncertainInitialSmsRequest: false,
      hasAcceptedInitialEmailRequest: false, hasUncertainInitialEmailRequest: false, hasPendingInitialRequest: false };
    const [intents, attempts] = await Promise.all([
      queryDocs(COLLECTIONS.notificationIntents, [
        { field: "churchId", value: churchId },
        { field: "formId", value: formId },
        { field: "recipientId", value: recipientId },
      ], { limit: 1000 }),
      queryDocs(COLLECTIONS.smsDeliveryAttempts, [
        { field: "churchId", value: churchId },
        { field: "recipientId", value: recipientId },
      ], { limit: 1000 }),
    ]);
    const requestIntents = intents.filter((intent) =>
      ["availability_request", "availability_reminder"].includes(intent.intentType) &&
      intent.churchId === churchId &&
      intent.formId === formId &&
      intent.recipientId === recipientId &&
      (intent.intentId || intent.id) !== excludeIntentId,
    );
    const requestIntentIds = new Set(requestIntents.map((intent) => intent.intentId || intent.id));
    const requestAttempts = attempts.filter((attempt) =>
      (!attempt.formId || attempt.formId === formId) &&
      ["initial", "availability_request", "availability_reminder", "reminder"].includes(attempt.purpose) &&
      (!attempt.notificationIntentId || requestIntentIds.has(attempt.notificationIntentId)),
    );
    const attemptByIntentId = new Map(requestAttempts
      .filter((attempt) => attempt.notificationIntentId)
      .map((attempt) => [attempt.notificationIntentId, attempt]));
    const entries = requestIntents.map((intent) => {
      const attempt = attemptByIntentId.get(intent.intentId || intent.id) ||
        requestAttempts.find((item) => item.attemptId === intent.attemptId);
      const accepted = intent.status === "sent" || Boolean(intent.providerAcceptedAttemptId) ||
        hasConfirmedSmsEvidence(attempt);
      const uncertain = ["sending", "unknown"].includes(intent.status) ||
        attempt?.outcome === "unknown" || attempt?.status === "pending" ||
        (attempt?.status === "failed" && !attempt.outcome);
      const pending = ["preview", "ready", "retryable_failure"].includes(intent.status);
      const failed = intent.status === "failed" && ["failed", "not_sent"].includes(intent.outcome || attempt?.outcome || "");
      const status = accepted ? "accepted" : uncertain ? "uncertain" : failed ? "failed" : "";
      return {
        status,
        pending,
        intentType: intent.intentType,
        channel: intent.channel || "sms",
        at: intent.createdAt || "",
        sentAt: accepted ? intent.sentAt || attempt?.acceptedAt || attempt?.sentAt || attempt?.updatedAt || intent.updatedAt || intent.createdAt || "" : "",
      };
    });
    for (const attempt of requestAttempts.filter((item) => !item.notificationIntentId || !requestIntentIds.has(item.notificationIntentId))) {
      const accepted = hasConfirmedSmsEvidence(attempt);
      const uncertain = attempt.outcome === "unknown" || attempt.status === "pending" ||
        (attempt.status === "failed" && !attempt.outcome);
      const failed = ["failed", "not_sent"].includes(attempt.outcome || "");
      entries.push({
        status: accepted ? "accepted" : uncertain ? "uncertain" : failed ? "failed" : "",
        intentType: attempt.intentType || (attempt.purpose === "availability_reminder" ? "availability_reminder" : "availability_request"),
        channel: "sms",
        at: attempt.createdAt || "",
        sentAt: accepted ? attempt.acceptedAt || attempt.sentAt || attempt.updatedAt || attempt.createdAt || "" : "",
      });
    }
    const relevant = entries.filter((entry) => entry.status).sort((left, right) =>
      String(right.at).localeCompare(String(left.at)),
    );
    const hasUncertainRequest = entries.some((entry) => entry.status === "uncertain");
    const initialEntries = entries.filter((entry) => entry.intentType === "availability_request");
    const initialSmsEntries = initialEntries.filter((entry) => entry.channel === "sms");
    const initialEmailEntries = initialEntries.filter((entry) => entry.channel === "email");
    const reminderEntries = entries.filter((entry) => entry.intentType === "availability_reminder");
    const reminderSmsEntries = reminderEntries.filter((entry) => entry.channel === "sms");
    const reminderEmailEntries = reminderEntries.filter((entry) => entry.channel === "email");
    return {
      status: hasUncertainRequest ? "uncertain" : relevant[0]?.status || "",
      lastSentAt: entries.filter((entry) => entry.status === "accepted")
        .map((entry) => entry.sentAt).filter(Boolean).sort().at(-1) || "",
      initialAcceptedAt: initialEntries.filter((entry) => entry.status === "accepted")
        .map((entry) => entry.sentAt).filter(Boolean).sort().at(-1) || "",
      reminderAcceptedAt: reminderEntries.filter((entry) => entry.status === "accepted")
        .map((entry) => entry.sentAt).filter(Boolean).sort().at(-1) || "",
      hasPriorAttempt: relevant.length > 0,
      hasAcceptedRequest: entries.some((entry) => entry.status === "accepted"),
      hasAcceptedInitialRequest: initialEntries.some((entry) => entry.status === "accepted"),
      hasAcceptedReminder: reminderEntries.some((entry) => entry.status === "accepted"),
      hasUncertainRequest,
      hasUncertainInitialRequest: initialEntries.some((entry) => entry.status === "uncertain"),
      hasUncertainReminder: reminderEntries.some((entry) => entry.status === "uncertain"),
      hasAcceptedInitialSmsRequest: initialSmsEntries.some((entry) => entry.status === "accepted"),
      hasUncertainInitialSmsRequest: initialSmsEntries.some((entry) => entry.status === "uncertain"),
      hasAcceptedInitialEmailRequest: initialEmailEntries.some((entry) => entry.status === "accepted"),
      hasUncertainInitialEmailRequest: initialEmailEntries.some((entry) => entry.status === "uncertain"),
      hasPendingInitialRequest: initialEntries.some((entry) => entry.pending),
      hasAcceptedSmsReminder: reminderSmsEntries.some((entry) => entry.status === "accepted"),
      hasUncertainSmsReminder: reminderSmsEntries.some((entry) => entry.status === "uncertain"),
      hasAcceptedEmailReminder: reminderEmailEntries.some((entry) => entry.status === "accepted"),
      hasUncertainEmailReminder: reminderEmailEntries.some((entry) => entry.status === "uncertain"),
    };
  };

  const prepareAvailabilityBatch = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = normalize(req.params.churchId);
      if (automaticSendsDisabled !== true) throw httpError(403, "Automatic notification sends are disabled by the server.");
      const intentType = normalize(req.body?.intentType);
      if (!["availability_request", "availability_reminder"].includes(intentType)) throw httpError(400, "Choose a form request or reminder.");
      const defaultAudience = intentType === "availability_reminder" ? "nonresponders" : "not_contacted";
      const requestedAudience = normalize(req.body?.audienceType) || defaultAudience;
      if (!["not_contacted", "nonresponders", "specific", "first", "reminder"].includes(requestedAudience) ||
          (intentType === "availability_reminder" && !["nonresponders", "reminder"].includes(requestedAudience))) {
        throw httpError(400, "Choose a valid audience for this message.");
      }
      const audienceType = normalizeAvailabilityAudience(requestedAudience, intentType);
      const formId = normalize(req.body?.formId);
      const memberIds = [...new Set((Array.isArray(req.body?.memberIds) ? req.body.memberIds : []).map(normalize).filter(Boolean))];
      if (memberIds.length > 500) throw httpError(400, "Select 500 or fewer volunteers, then try again.");
      const requestKey = normalize(req.body?.requestKey).slice(0, 120);
      if (!formId || !requestKey || !memberIds.length) throw httpError(400, "Choose a form, at least one volunteer, and a batch request key.");
      const access = await authorizeForm(req, churchId, formId);
      const admin = access.admin;
      const authorizationFingerprint = accessFingerprintFor(access);
      const batchId = hashValue(`${churchId}|notification-batch|${requestKey}`);
      let batch = await reserveAvailabilityBatch({ churchId, formId, intentType, audienceType, batchId, actorUid: admin.user.uid, selectedMemberIds: memberIds });
      if (batch.status !== "preparing") return res.json({ success: true, batch: await formatBatchDetail(batch, { privacySafe: access.scoped }) });
      const prepared = await prepareAvailabilityNotificationRecipients({ churchId, formId, memberIds, purpose: intentType, audienceType, actorUid: admin.user.uid });
      const historyByRecipientId = new Map();
      await mapWithConcurrency(prepared.results || [], 8, async (result) => {
        if (!result.recipientId) return;
        historyByRecipientId.set(result.recipientId, await getAvailabilityRequestHistory({
          churchId, formId, recipientId: result.recipientId,
        }));
      });
      const rows = [];
      const intentIds = [];
      for (const result of prepared.results) {
        const member = result.member || {};
        const requestHistory = historyByRecipientId.get(result.recipientId) || {
          status: "", lastSentAt: "", hasPriorAttempt: false, hasAcceptedRequest: false, hasUncertainRequest: false,
        };
        const row = {
          memberId: result.memberId,
          memberName: [member.firstName, member.lastName].filter(Boolean).join(" ") || "Volunteer",
          recipientId: result.recipientId || "",
          maskedPhoneNumber: result.maskedPhoneNumber || "",
          eligibilityStatus: result.eligibilityStatus || "",
          exclusionReason: result.exclusionReason || "",
          status: result.eligible ? "preview" : "excluded",
          segmentCount: 0,
          previousDeliveryStatus: requestHistory.status,
          previousSentAt: requestHistory.lastSentAt,
          respondedAt: result.recipient?.respondedAt || "",
        };
        if (result.eligible && audienceType === "nonresponders" && requestHistory.hasUncertainRequest) {
          row.status = "excluded";
          row.exclusionReason = "We couldn't confirm whether a previous message was sent. Check message status before preparing a reminder.";
          rows.push(row);
          continue;
        }
        if (result.eligible && audienceType === "not_contacted" && (requestHistory.hasAcceptedRequest || requestHistory.hasUncertainRequest)) {
          row.status = "excluded";
          row.exclusionReason = requestHistory.hasUncertainRequest
            ? "We couldn't confirm whether a previous message was sent. Check message status before choosing a new message."
            : "This volunteer has already received a message. Choose them specifically to send another.";
          rows.push(row);
          continue;
        }
        if (result.eligible) {
          // A durable batch is one deliberate operation. Repeating the same
          // request key returns this batch; a new review gets a new batch id.
          // Historical reminder identities remain readable, but no round
          // number participates in identity for newly prepared messages.
          const key = `${intentType}|${formId}|${result.recipientId}|${batchId}`;
          const id = intentIdFor(hashValue, churchId, key);
          const existing = await getDoc(COLLECTIONS.notificationIntents, id);
          if (existing?.batchId === batchId) {
            const reviewed = await prepareIntentReview({ intentId: id, ...existing }, { authorizationFingerprint });
            row.intentId = id;
            row.status = reviewed.intent.status;
            row.segmentCount = measureSmsMessage(reviewed.validated.message).segmentCount;
            row.maskedPhoneNumber = reviewed.validated.phoneNumber ? `••• ••• ${reviewed.validated.phoneNumber.slice(-4)}` : "";
            row.eligibilityStatus = reviewed.validated.eligibilityStatus;
            row.approvalVersion = reviewed.approvalVersion;
            if (!reviewed.eligible) {
              row.status = "excluded";
              row.exclusionReason = reviewed.validated.eligibilityStatus === "opted_out" ? "This phone number has opted out of SMS." : "This volunteer is not eligible for SMS.";
              row.intentId = "";
            }
          } else if (existing && ["preview", "ready", "failed"].includes(existing.status)) {
            const previousBatchId = normalize(existing.batchId);
            if (previousBatchId && previousBatchId !== batchId) {
              const previousBatch = await getDoc(COLLECTIONS.notificationBatches, previousBatchId);
              if (previousBatch?.status === "dispatching") {
                row.status = existing.status;
                row.exclusionReason = "A previous batch is currently being dispatched.";
                rows.push(row);
                continue;
              }
              if (previousBatch) await setDoc(COLLECTIONS.notificationBatches, previousBatchId, { status: "superseded", supersededAt: nowIso(), updatedAt: nowIso() }, { merge: true });
            }
            const moved = await mutateIntent(churchId, id, (current, attempt) => {
              if (!current || current.churchId !== churchId || current.batchId !== existing.batchId ||
                  !["preview", "ready", "failed"].includes(current.status) || current.providerAcceptedAttemptId || hasConfirmedSmsEvidence(attempt) || attempt?.outcome === "unknown") return null;
              return { batchId, status: current.status === "failed" ? "ready" : current.status, approvalSnapshot: null, updatedAt: nowIso() };
            });
            if (moved?.batchId !== batchId) {
              row.status = moved?.status || "excluded";
              row.exclusionReason = "A previous send is already handled or unresolved.";
              rows.push(row);
              continue;
            }
            const reviewed = await prepareIntentReview(moved, { authorizationFingerprint });
            row.intentId = id;
            row.status = reviewed.eligible ? reviewed.intent.status : "excluded";
            row.segmentCount = measureSmsMessage(reviewed.validated.message).segmentCount;
            row.maskedPhoneNumber = reviewed.validated.phoneNumber ? `••• ••• ${reviewed.validated.phoneNumber.slice(-4)}` : "";
            row.eligibilityStatus = reviewed.validated.eligibilityStatus;
            row.approvalVersion = reviewed.approvalVersion;
            if (!reviewed.eligible) {
              row.intentId = "";
              row.exclusionReason = reviewed.validated.eligibilityStatus === "opted_out" ? "This phone number has opted out of SMS." : "This volunteer is not eligible for SMS.";
            }
          } else if (existing) {
            row.status = existing.status;
            row.exclusionReason = existing.status === "sent" ? "This message was already sent." : existing.status === "unknown" ? "We couldn't confirm whether this message was sent. Check message status before choosing a new message." : existing.status === "sending" ? "This message is already being sent." : "A previous message operation already exists.";
          } else {
            const message = buildTeamIntakeSms({
              churchName: result.churchName,
              formName: prepared.form.name,
              publicUrl: result.publicUrl,
              intentType,
              collectsAvailability: intakeFormCollectsServiceAvailability(prepared.form.enabledFields, prepared.form.availabilityOccurrences),
            });
            const intent = createNotificationIntent({
              churchId, intentType, sourceType: "team_intake_recipient",
              sourceId: result.recipientId, formId, recipientId: result.recipientId,
              batchId, reminderRound: batch.reminderRound, memberId: result.memberId,
              audienceType, idempotencyKey: key, message: message.body, now: nowIso(),
            });
            const db = requireFirestore();
            if (db) {
              await db.runTransaction(async (transaction) => {
                const ref = db.collection(COLLECTIONS.notificationIntents).doc(id);
                const snapshot = await transaction.get(ref);
                if (!snapshot.exists) transaction.create(ref, { intentId: id, ...intent });
              });
            } else {
              await mutateIntent(churchId, id, (current) => current ? null : { intentId: id, ...intent });
            }
            const savedIntent = await getDoc(COLLECTIONS.notificationIntents, id) || { intentId: id, ...intent };
            const reviewed = await prepareIntentReview(savedIntent, { authorizationFingerprint });
            row.status = reviewed.eligible ? "preview" : "excluded";
            row.intentId = reviewed.eligible ? id : "";
            row.segmentCount = measureSmsMessage(reviewed.validated.message).segmentCount;
            row.maskedPhoneNumber = reviewed.validated.phoneNumber ? `••• ••• ${reviewed.validated.phoneNumber.slice(-4)}` : "";
            row.eligibilityStatus = reviewed.validated.eligibilityStatus;
            row.approvalVersion = reviewed.approvalVersion;
            if (!reviewed.eligible) row.exclusionReason = reviewed.validated.eligibilityStatus === "opted_out" ? "This phone number has opted out of SMS." : "This volunteer is not eligible for SMS.";
          }
          if (row.intentId) intentIds.push(row.intentId);
        }
        rows.push(row);
      }
      batch = {
        ...batch, status: "prepared", selectedMemberIds: memberIds,
        recipients: rows, intentIds,
        reviewVersion: notificationBatchReviewVersion(hashValue, { batchId, selectedMemberIds: memberIds, recipients: rows }),
        preparedAt: nowIso(), updatedAt: nowIso(),
      };
      const latestAccess = await authorizeForm(req, churchId, formId);
      if (accessFingerprintFor(latestAccess) !== authorizationFingerprint) {
        throw httpError(409, "Team permissions changed while messages were being prepared. Review the messages again.");
      }
      await setDoc(COLLECTIONS.notificationBatches, batchId, batch, { merge: true });
      return res.json({ success: true, batch: await formatBatchDetail(batch, { privacySafe: access.scoped }) });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false, errorMessage: safeErrorMessage(error, "Could not prepare this message batch."), ...(error?.code === "AUTH_CSRF_MISMATCH" ? { code: error.code } : {}) });
    }
  };

  const getAvailabilityBatch = async (req, res) => {
    try {
      const churchId = normalize(req.params.churchId);
      const batch = await getBatchForChurch(normalize(req.params.batchId), churchId);
      if (batch.intentType === "custom_message") {
        await authorizeCustomBatch(req, batch);
        return res.json({ success: true, batch: await customBatchDetail(batch) });
      }
      if (batch.intentType === "schedule_initial_notification" && batch.scheduleId) {
        const access = await authorizeScheduleSource(req, churchId, batch.scheduleId);
        if (batch.sourceType !== "team_schedule" || batch.event !== "initial") throw httpError(404, "Message batch not found.");
        const authorizationFingerprint = accessFingerprintFor({ ...access, schedule: access.schedule });
        const currentBatch = { ...batch, recipients: await Promise.all((batch.recipients || []).map(async (row) => {
          if (!row.intentId || !row.approvalVersion) return row;
          const intent = await getDoc(COLLECTIONS.notificationIntents, row.intentId);
          if (!intent || intent.churchId !== churchId || intent.batchId !== batch.batchId) {
            return { ...row, sourceStale: true, exclusionReason: "This message is no longer available. Review the current schedule again." };
          }
          try {
            const validated = await validateIntent(intent, { requireConsent: false, responseUrlOverride: intent.approvalSnapshot?.responseUrl || "" });
            validated.availabilityAccessFingerprint = authorizationFingerprint;
            if (!reviewStillMatches(intent, validated, row.approvalVersion, authorizationFingerprint, {
              allowExpired: Boolean(batch.approval?.reviewVersion === batch.reviewVersion && ["approved", "dispatching"].includes(batch.status)),
            })) {
              return { ...row, sourceStale: true, exclusionReason: "Assignments, consent, or permissions changed. Review the current schedule again." };
            }
          } catch {
            return { ...row, sourceStale: true, exclusionReason: "Assignments, consent, or permissions changed. Review the current schedule again." };
          }
          return row;
        })) };
        return res.json({ success: true, privacySafe: Boolean(access.scoped), batch: await scheduleInitialBatchDetail(currentBatch, { privacySafe: access.scoped }) });
      }
      if (!batch.formId) throw httpError(404, "Message batch not found.");
      const access = await authorizeForm(req, churchId, batch.formId);
      let current = batch;
      if (batch.status === "dispatching" && isStaleSending({ sendStartedAt: batch.dispatchStartedAt })) {
        const db = requireFirestore();
        if (db) {
          current = await db.runTransaction(async (transaction) => {
            const ref = db.collection(COLLECTIONS.notificationBatches).doc(batch.batchId);
            const snapshot = await transaction.get(ref);
            const latest = snapshot.exists ? { batchId: snapshot.id, ...snapshot.data() } : null;
            if (!latest || latest.churchId !== churchId) throw httpError(404, "Message batch not found.");
            if (latest.status !== "dispatching" || !isStaleSending({ sendStartedAt: latest.dispatchStartedAt })) return latest;
            const recovered = { ...latest, status: "partial", dispatchInterruptedAt: nowIso(), updatedAt: nowIso() };
            transaction.set(ref, recovered, { merge: true });
            return recovered;
          });
        } else {
          current = await runMemoryClaim(batch.batchId, async () => {
            const latest = await getBatchForChurch(batch.batchId, churchId);
            if (latest.status !== "dispatching" || !isStaleSending({ sendStartedAt: latest.dispatchStartedAt })) return latest;
            const recovered = { ...latest, status: "partial", dispatchInterruptedAt: nowIso(), updatedAt: nowIso() };
            await setDoc(COLLECTIONS.notificationBatches, batch.batchId, recovered, { merge: true });
            return recovered;
          });
        }
      }
      return res.json({ success: true, batch: await formatBatchDetail(current, { privacySafe: access.scoped }) });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false, errorMessage: safeErrorMessage(error, "Could not load this message batch."), ...(error?.code === "AUTH_CSRF_MISMATCH" ? { code: error.code } : {}) });
    }
  };

  const abandonAvailabilityBatch = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = normalize(req.params.churchId);
      const batchId = normalize(req.params.batchId);
      const existing = await getBatchForChurch(batchId, churchId);
      if (!existing.formId || existing.intentType === "schedule_initial_notification") throw httpError(404, "Message batch not found.");
      const access = await authorizeForm(req, churchId, existing.formId);
      const actorUid = access.admin?.user?.uid || "";
      const assertNeverStarted = (batch, intents) => {
        const summary = batch?.summary || {};
        const hasSummaryActivity = [summary.sent, summary.delivered, summary.failed, summary.uncertain, summary.sending]
          .some((count) => Number(count || 0) > 0);
        const hasRecipientActivity = (batch?.recipients || []).some((row) =>
          row.attemptId || ["sending", "sent", "delivered", "failed", "unknown"].includes(row.status) || row.attemptOutcome === "unknown",
        );
        const intentsAreUnsent = intents.every((intent) => intent && intent.churchId === churchId &&
          intent.batchId === batchId && ["preview", "ready"].includes(intent.status) &&
          !intent.attemptId && !intent.providerAcceptedAttemptId);
        if (batch?.status !== "prepared" || batch.dispatchStartedAt || hasSummaryActivity || hasRecipientActivity || !intentsAreUnsent) {
          throw httpError(409, "This message may have started sending and can't be discarded. Check its delivery status.");
        }
      };
      const abandon = (batch) => ({
        ...batch,
        status: "abandoned",
        abandonedByUid: actorUid,
        abandonedAt: nowIso(),
        updatedAt: nowIso(),
      });
      const db = requireFirestore();
      let batch;
      if (db) {
        batch = await db.runTransaction(async (transaction) => {
          const ref = db.collection(COLLECTIONS.notificationBatches).doc(batchId);
          const snapshot = await transaction.get(ref);
          const current = snapshot.exists ? { batchId: snapshot.id, ...snapshot.data() } : null;
          if (!current || current.churchId !== churchId || current.formId !== existing.formId) throw httpError(404, "Message batch not found.");
          const intentSnapshots = await Promise.all((current.intentIds || []).map((intentId) =>
            transaction.get(db.collection(COLLECTIONS.notificationIntents).doc(intentId)),
          ));
          const intents = intentSnapshots.map((intentSnapshot) => intentSnapshot.exists
            ? { intentId: intentSnapshot.id, ...intentSnapshot.data() }
            : null);
          assertNeverStarted(current, intents);
          const next = abandon(current);
          transaction.set(ref, next, { merge: false });
          return next;
        });
      } else {
        batch = await runMemoryClaim(batchId, async () => {
          const current = await getBatchForChurch(batchId, churchId);
          const intents = await Promise.all((current.intentIds || []).map((intentId) => getDoc(COLLECTIONS.notificationIntents, intentId)));
          assertNeverStarted(current, intents);
          const next = abandon(current);
          await setDoc(COLLECTIONS.notificationBatches, batchId, next, { merge: false });
          return next;
        });
      }
      return res.json({ success: true, batch: await formatBatchDetail(batch, { privacySafe: access.scoped }) });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false, errorMessage: safeErrorMessage(error, "Could not discard this unsent review."), ...(error?.code === "AUTH_CSRF_MISMATCH" ? { code: error.code } : {}) });
    }
  };

  const dispatchAvailabilityBatch = async (req, res) => {
    try {
      await assertCsrf(req);
      const churchId = normalize(req.params.churchId);
      const batchId = normalize(req.params.batchId);
      const existingBatch = await getBatchForChurch(batchId, churchId);
      if (existingBatch.intentType === "custom_message") {
        const access = await authorizeCustomBatch(req, existingBatch);
        if (req.body?.confirmed !== true) throw httpError(400, "Review this message before sending.");
        const claim = (current) => {
          if (!current || current.intentType !== "custom_message" || current.createdByUid !== existingBatch.createdByUid) {
            throw httpError(404, "Message not found.");
          }
          return claimReviewedNotificationBatch({ current, churchId,
            approvalVersion: normalize(req.body?.approvalVersion), actorUid: access.admin.user.uid,
            now: nowIso(), isStaleSending, httpError });
        };
        const db = requireFirestore();
        const batch = db ? await db.runTransaction(async (transaction) => {
          const ref = db.collection(COLLECTIONS.notificationBatches).doc(batchId);
          const snapshot = await transaction.get(ref);
          const next = claim(snapshot.exists ? { batchId: snapshot.id, ...snapshot.data() } : null);
          transaction.set(ref, next, { merge: false });
          return next;
        }) : await runMemoryClaim(batchId, async () => {
          const next = claim(await getBatchForChurch(batchId, churchId));
          await setDoc(COLLECTIONS.notificationBatches, batchId, next, { merge: false });
          return next;
        });
        let nextBatch = await executeReviewedNotificationBatch({
          batch, getIntent: (id) => getDoc(COLLECTIONS.notificationIntents, id),
          matchesSource: (intent) => intent.sourceType === "custom_message" &&
            intent.sourceId === batchId && intent.intentType === "custom_message",
          isStaleSending, markUnknownAfterInterruption, nowIso,
          sendReviewedIntent: async ({ intentId, approvalVersion }) => {
            const sendRes = { statusCode: 200, status(code) { this.statusCode = code; return this; },
              json(payload) { this.payload = payload; return this; } };
            await sendIntentOperation({
              req, res: sendRes, churchId, intentId,
              confirmed: true, approvalVersion, csrfValidated: true,
            });
            return { ...(sendRes.payload || {}), statusCode: sendRes.statusCode };
          },
        });
        const dispatchedIntents = await Promise.all((nextBatch.intentIds || []).map((id) => getDoc(COLLECTIONS.notificationIntents, id)));
        const dispatchedAttempts = await Promise.all(dispatchedIntents.map((intent) => intent?.attemptId
          ? getDoc(COLLECTIONS.smsDeliveryAttempts, intent.attemptId) : null));
        const approvedVersionByIntentId = new Map((batch.recipients || []).map((row) => [row.intentId, row.approvalVersion]));
        const noProviderAttemptStarted = dispatchedIntents.length > 0 && dispatchedIntents.every((intent, index) => {
          const retainsApprovedReview = intent && ["preview", "ready"].includes(intent.status) &&
            !intent.providerAcceptedAttemptId &&
            intent.approvalSnapshot?.approvalVersion === approvedVersionByIntentId.get(intent.intentId);
          const noProviderCall = !intent?.attemptId ||
            (dispatchedAttempts[index]?.providerCallStarted === false && dispatchedAttempts[index]?.outcome === "not_sent");
          return Boolean(retainsApprovedReview && noProviderCall);
        });
        const preflightFailure = (nextBatch.lastDispatchResults || []).find((result) =>
          result.outcome === "not_sent" && (result.errorMessage || result.error));
        if (noProviderAttemptStarted && preflightFailure) {
          const statusCode = Number.isInteger(preflightFailure.statusCode) ? preflightFailure.statusCode : 409;
          const safeReason = preflightFailure.statusCode >= 500
            ? "Could not send this message."
            : preflightFailure.errorMessage || preflightFailure.error;
          const unstartedIntentIds = new Set(dispatchedIntents.map((intent) => intent.intentId));
          nextBatch = {
            ...nextBatch,
            status: "prepared",
            recipients: (nextBatch.recipients || []).map((row) => {
              if (!unstartedIntentIds.has(row.intentId)) return row;
              const { exclusionReason: _dispatchError, ...recipient } = row;
              return { ...recipient, status: "preview", exclusionReason: "" };
            }),
            updatedAt: nowIso(),
          };
          await setDoc(COLLECTIONS.notificationBatches, batchId, nextBatch, { merge: false });
          return res.status(statusCode).json({
            success: false,
            outcome: "not_sent",
            errorMessage: safeReason || "Could not send this message.",
          });
        }
        await setDoc(COLLECTIONS.notificationBatches, batchId, nextBatch, { merge: true });
        return res.json({ success: true, batch: await customBatchDetail(nextBatch) });
      }
      if (existingBatch.intentType === "schedule_initial_notification" && existingBatch.scheduleId) {
        const access = await authorizeScheduleSource(req, churchId, existingBatch.scheduleId);
        if (existingBatch.sourceType !== "team_schedule" || existingBatch.event !== "initial") throw httpError(404, "Message batch not found.");
        if (access.schedule.published === false) throw httpError(409, "Publish this schedule before sending it.");
        if (existingBatch.status === "paused") {
          throw httpError(409, "This batch paused after management access changed. Review the remaining messages again and approve the new review to resume.");
        }
        const approvalAlreadyRecorded = existingBatch.approval?.reviewVersion === existingBatch.reviewVersion &&
          ["approved", "dispatching", "complete", "partial"].includes(existingBatch.status);
        if (req.body?.confirmed !== true || normalize(req.body?.approvalVersion) !== existingBatch.reviewVersion) {
          throw httpError(409, "This schedule review changed. Review the current messages again.");
        }
        if (!isScheduleBulkDispatchReady()) {
          throw httpError(503, scheduleSmsDispatchConfig.readinessMessage || "Bulk schedule SMS requires Firestore and explicit server-side readiness configuration.");
        }
        const actorUid = access.admin?.user?.uid || "";
        const authorizationFingerprint = accessFingerprintFor({ ...access, schedule: access.schedule });
        let batch = existingBatch;
        if (existingBatch.approval?.reviewVersion !== existingBatch.reviewVersion ||
            !["approved", "dispatching", "complete", "partial", "paused"].includes(existingBatch.status)) {
          const approvedRecipients = await readAndValidateScheduleApprovalRecipients(existingBatch, authorizationFingerprint);
          const db = requireFirestore();
          const commit = async (current, schedule, intentsById) => {
            if (!schedule || schedule.churchId !== churchId || schedule.archivedAt || schedule.published === false) {
              throw httpError(409, "This schedule is no longer published and available for SMS.");
            }
            if (!current || current.reviewVersion !== existingBatch.reviewVersion) {
              throw httpError(409, "This schedule review changed. Review the current messages again.");
            }
            if (current.approval?.reviewVersion === current.reviewVersion &&
                ["approved", "dispatching", "complete", "partial", "paused"].includes(current.status)) return current;
            const latestApprovedRecipients = (current.recipients || []).map((row) => {
              if (!row.intentId) return approvedRecipientSnapshot(row, null);
              const intent = intentsById.get(row.intentId);
              const prevalidated = approvedRecipients.find((item) => item.intentId === row.intentId);
              if (!intent || !prevalidated || intent.churchId !== churchId || intent.batchId !== current.batchId ||
                  intent.sourceType !== "team_schedule" || intent.sourceId !== current.scheduleId ||
                  intent.memberId !== row.memberId || !["preview", "ready"].includes(intent.status) ||
                  intent.approvalSnapshot?.approvalVersion !== row.approvalVersion ||
                  intent.approvalSnapshot?.approvalVersion !== prevalidated.approvalVersion ||
                  intent.message !== prevalidated.message || Number(intent.approvalSnapshot?.expiresAt || 0) <= Date.now()) {
                throw httpError(409, "A reviewed message changed or expired. Review the current schedule messages again.");
              }
              return approvedRecipientSnapshot(row, intent);
            });
            return approveReviewedScheduleBatch({
              current, churchId, scheduleId: existingBatch.scheduleId,
              approvalVersion: normalize(req.body?.approvalVersion), actorUid,
              approvedRecipients: latestApprovedRecipients, now: nowIso(), httpError,
            });
          };
          if (db) {
            batch = await db.runTransaction(async (transaction) => {
              const batchRef = db.collection(COLLECTIONS.notificationBatches).doc(batchId);
              const scheduleRef = db.collection(COLLECTIONS.teamSchedules).doc(existingBatch.scheduleId);
              const [batchSnapshot, scheduleSnapshot] = await Promise.all([
                transaction.get(batchRef), transaction.get(scheduleRef),
              ]);
              const current = batchSnapshot.exists ? { batchId: batchSnapshot.id, ...batchSnapshot.data() } : null;
              const currentSchedule = scheduleSnapshot.exists ? { scheduleId: scheduleSnapshot.id, ...scheduleSnapshot.data() } : null;
              const intentSnapshots = await Promise.all((current?.intentIds || []).map((intentId) =>
                transaction.get(db.collection(COLLECTIONS.notificationIntents).doc(intentId)),
              ));
              const intentsById = new Map(intentSnapshots.map((snapshot, index) => [
                current.intentIds[index], snapshot.exists ? { intentId: snapshot.id, ...snapshot.data() } : null,
              ]));
              const approved = await commit(current, currentSchedule, intentsById);
              if (approved !== current) transaction.set(batchRef, approved, { merge: false });
              return approved;
            });
          } else {
            batch = await runMemoryClaim(batchId, async () => {
              const [current, currentSchedule] = await Promise.all([
                getBatchForChurch(batchId, churchId), getDoc(COLLECTIONS.teamSchedules, existingBatch.scheduleId),
              ]);
              const intentRows = await Promise.all((current.intentIds || []).map((id) => getDoc(COLLECTIONS.notificationIntents, id)));
              const intentsById = new Map((current.intentIds || []).map((id, index) => [id, intentRows[index]]));
              const approved = await commit(current, currentSchedule, intentsById);
              if (approved !== current) await setDoc(COLLECTIONS.notificationBatches, batchId, approved, { merge: false });
              return approved;
            });
          }
        }
        const detail = await scheduleInitialBatchDetail(batch, { privacySafe: access.scoped });
        if (!approvalAlreadyRecorded) {
          logger.info?.("schedule_sms.batch_approved", {
            batchId: batch.batchId,
            scheduleId: batch.scheduleId,
            recipientCount: batch.approval?.recipients?.length || 0,
            totalSegments: (batch.approval?.recipients || []).reduce((sum, recipient) => sum + Number(recipient.segmentCount || 0), 0),
          });
        }
        res.json({
          success: true,
          batch: detail,
        });
        scheduleBatchDispatcher?.wake();
        return;
      }
      if (!existingBatch.formId) throw httpError(404, "Message batch not found.");
      const access = await authorizeForm(req, churchId, existingBatch.formId);
      const admin = access.admin;
      if (req.body?.confirmed !== true) throw httpError(400, "Confirm this exact message batch before sending.");
      const requestedApprovalVersion = normalize(req.body?.approvalVersion);
      const acknowledgedUncertainMemberIds = [...new Set((Array.isArray(req.body?.acknowledgedUncertainMemberIds)
        ? req.body.acknowledgedUncertainMemberIds : []).map(normalize).filter(Boolean))].sort();
      const reviewedEligibleRows = [];
      for (const row of existingBatch.recipients || []) {
        if (!row.recipientId || !row.intentId || !(row.eligible === true || ["preview", "ready"].includes(row.status))) continue;
        const currentIntent = await getDoc(COLLECTIONS.notificationIntents, row.intentId);
        if (currentIntent?.churchId === churchId && currentIntent?.batchId === batchId &&
            currentIntent?.formId === existingBatch.formId && currentIntent?.recipientId === row.recipientId &&
            currentIntent?.memberId === row.memberId && currentIntent?.sourceType === "team_intake_recipient" &&
            currentIntent?.intentType === existingBatch.intentType && ["preview", "ready"].includes(currentIntent?.status)) {
          reviewedEligibleRows.push(row);
        }
      }
      const uncertaintyChecks = await Promise.all(reviewedEligibleRows
        .map(async (row) => ({
          memberId: row.memberId,
          uncertain: (await getAvailabilityRequestHistory({
            churchId,
            formId: existingBatch.formId,
            recipientId: row.recipientId,
          })).hasUncertainRequest,
        })));
      const uncertainMemberIds = [...new Set([
        ...uncertaintyChecks.filter((row) => row.uncertain).map((row) => row.memberId),
        ...reviewedEligibleRows
          .filter((row) => row.previousDeliveryStatus === "uncertain")
          .map((row) => row.memberId),
      ])].sort();
      const reminderBatch = normalizeAvailabilityAudience(existingBatch.audienceType, existingBatch.intentType) === "nonresponders";
      if ((reminderBatch && uncertainMemberIds.length > 0) ||
          uncertainMemberIds.some((id) => !acknowledgedUncertainMemberIds.includes(id)) ||
          acknowledgedUncertainMemberIds.some((id) => !uncertainMemberIds.includes(id))) {
        const newlyUncertain = new Set(uncertaintyChecks
          .filter((row) => row.uncertain && (existingBatch.recipients || []).find((recipient) => recipient.memberId === row.memberId)?.previousDeliveryStatus !== "uncertain")
          .map((row) => row.memberId));
        if (newlyUncertain.size) {
          const refreshedRecipients = (existingBatch.recipients || []).map((row) => newlyUncertain.has(row.memberId)
            ? { ...row, previousDeliveryStatus: "uncertain" }
            : row);
          const refreshedBatch = {
            ...existingBatch,
            recipients: refreshedRecipients,
            reviewVersion: notificationBatchReviewVersion(hashValue, {
              batchId,
              selectedMemberIds: existingBatch.selectedMemberIds || [],
              recipients: refreshedRecipients,
            }),
            updatedAt: nowIso(),
          };
          await setDoc(COLLECTIONS.notificationBatches, batchId, refreshedBatch, { merge: true });
        }
        throw httpError(409, reminderBatch
          ? "We couldn't confirm whether a previous message was sent. Check message history before sending a reminder."
          : "Review the delivery warning and confirm before sending a new message to someone whose previous send is unconfirmed.");
      }
      const db = requireFirestore();
      let batch;
      const claim = (current) => claimReviewedNotificationBatch({
        current, churchId, approvalVersion: requestedApprovalVersion,
        actorUid: admin.user.uid, now: nowIso(), isStaleSending, httpError,
        acknowledgedUncertainMemberIds,
      });
      if (db) {
        batch = await db.runTransaction(async (transaction) => {
          const ref = db.collection(COLLECTIONS.notificationBatches).doc(batchId);
          const snapshot = await transaction.get(ref);
          const current = snapshot.exists ? { batchId: snapshot.id, ...snapshot.data() } : null;
          const next = claim(current);
          transaction.set(ref, next, { merge: true });
          return next;
        });
      } else {
        batch = await runMemoryClaim(batchId, async () => {
          const current = await getBatchForChurch(batchId, churchId);
          const next = claim(current);
          await setDoc(COLLECTIONS.notificationBatches, batchId, next, { merge: true });
          return next;
        });
      }
      const nextBatch = await executeReviewedNotificationBatch({
        batch,
        getIntent: (intentId) => getDoc(COLLECTIONS.notificationIntents, intentId),
        matchesSource: (intent) => intent.sourceType === "team_intake_recipient" && intent.formId === batch.formId && intent.intentType === batch.intentType && ["availability_request", "availability_reminder"].includes(intent.intentType),
        isStaleSending,
        markUnknownAfterInterruption,
        nowIso,
        sendReviewedIntent: async ({ intentId, approvalVersion }) => {
          // Compatibility adapter: retain the current authenticated manual-send
          // entry point while the batch executor stays independent of Express.
          const reviewedIntent = await getDoc(COLLECTIONS.notificationIntents, intentId);
          if (reviewedIntent?.sourceType === "team_intake_recipient" &&
              ["availability_request", "availability_reminder"].includes(reviewedIntent.intentType)) {
            const requestHistory = await getAvailabilityRequestHistory({
              churchId,
              formId: batch.formId,
              recipientId: reviewedIntent.recipientId,
            });
            const acknowledgment = batch.uncertainOutcomeAcknowledgment;
            const hasAcknowledgedRisk = acknowledgment?.reviewVersion === batch.reviewVersion &&
              acknowledgment.memberIds?.includes(reviewedIntent.memberId);
            const isReminder = normalizeAvailabilityAudience(batch.audienceType, batch.intentType) === "nonresponders" || reviewedIntent.intentType === "availability_reminder";
            if (requestHistory.hasUncertainRequest && (isReminder || !hasAcknowledgedRisk)) {
              return {
                success: false,
                errorMessage: isReminder
                  ? "We couldn't confirm whether a previous message was sent. Check message history before sending a reminder."
                  : "A previous message outcome became unconfirmed. Review this volunteer before sending again.",
              };
            }
          }
          const sendRes = {
            statusCode: 200,
            status(code) { this.statusCode = code; return this; },
            json(payload) { this.payload = payload; return this; },
          };
          await sendIntentOperation({
            req, res: sendRes, churchId, intentId,
            confirmed: true, approvalVersion, csrfValidated: true,
          });
          return sendRes.payload;
        },
      });
      await setDoc(COLLECTIONS.notificationBatches, batchId, nextBatch, { merge: true });
      return res.json({ success: true, batch: await formatBatchDetail(nextBatch, { privacySafe: access.scoped }) });
    } catch (error) {
      return res.status(error.statusCode || 500).json({ success: false,
        errorMessage: safeIntentSendFailureMessage(error, "Could not send this message batch.", [scheduleSmsDispatchConfig.readinessMessage]),
        ...(error?.code === "AUTH_CSRF_MISMATCH" ? { code: error.code } : {}) });
    }
  };

  const currentScheduleRecipientState = async (batch, approvedRecipient) => {
    const intent = await getDoc(COLLECTIONS.notificationIntents, approvedRecipient.intentId);
    if (!intent || intent.churchId !== batch.churchId || intent.batchId !== batch.batchId ||
        intent.sourceType !== "team_schedule" || intent.sourceId !== batch.scheduleId ||
        intent.memberId !== approvedRecipient.memberId) {
      return { memberId: approvedRecipient.memberId, intentId: approvedRecipient.intentId, status: "excluded", outcome: "not_sent" };
    }
    const attemptIds = [...new Set([intent.attemptId, intent.providerAcceptedAttemptId].filter(Boolean))];
    const attempts = await Promise.all(attemptIds.map((id) => getDoc(COLLECTIONS.smsDeliveryAttempts, id)));
    const acceptedAttempt = attempts.find(hasConfirmedSmsEvidence);
    if (acceptedAttempt && intent.attemptId !== acceptedAttempt.attemptId) {
      return {
        memberId: approvedRecipient.memberId,
        intentId: approvedRecipient.intentId,
        status: "sent",
        attemptId: acceptedAttempt.attemptId,
        attemptStatus: acceptedAttempt.status || "accepted",
        outcome: "confirmed",
      };
    }
    if (acceptedAttempt && (intent.status !== "sent" || intent.providerAcceptedAttemptId !== acceptedAttempt.attemptId)) {
      await reconcileDelivery({
        churchId: batch.churchId,
        intentId: intent.intentId,
        attemptId: acceptedAttempt.attemptId,
        update: {
          providerMessageId: acceptedAttempt.providerMessageId || "",
          status: acceptedAttempt.status || "accepted",
          outcome: "confirmed",
        },
      });
      return currentScheduleRecipientState(batch, approvedRecipient);
    }
    if (intent.status === "sending" && isStaleSending(intent)) {
      await markUnknownAfterInterruption(intent);
      return currentScheduleRecipientState(batch, approvedRecipient);
    }
    if (["preview", "ready"].includes(intent.status) &&
        intent.approvalSnapshot?.approvalVersion !== approvedRecipient.approvalVersion) {
      return {
        memberId: approvedRecipient.memberId,
        intentId: approvedRecipient.intentId,
        status: "excluded",
        outcome: "not_sent",
        exclusionReason: "This message changed after approval. Review the current schedule again.",
      };
    }
    const attempt = attempts.find((item) => item?.attemptId === intent.attemptId) || null;
    return {
      memberId: approvedRecipient.memberId,
      intentId: approvedRecipient.intentId,
      status: intent.status,
      attemptId: intent.attemptId || "",
      attemptStatus: attempt?.status || "",
      outcome: intent.outcome || attempt?.outcome || "",
      exclusionReason: intent.status === "preview" && !intent.approvalSnapshot?.approvalVersion
        ? "This message is no longer eligible under the approved review."
        : "",
    };
  };

  const scheduleBatchStore = createScheduleBatchStoreOperations({
    requireFirestore, COLLECTIONS, getDoc, setDoc, queryDocs, runMemoryClaim, httpError,
  });
  scheduleBatchDispatcher = createScheduleBatchDispatcher({
    ...scheduleBatchStore,
    isStillAuthorized: async (batch) => {
      try {
        await authorizeScheduleActor({
          churchId: batch.churchId,
          scheduleId: batch.scheduleId,
          actorUid: batch.approval?.actorUid,
        });
        return true;
      } catch {
        return false;
      }
    },
    ...scheduleSmsDispatchConfig,
    processRecipient: async ({ batch, recipient, ownership }) => {
      const intent = await getDoc(COLLECTIONS.notificationIntents, recipient.intentId);
      if (!intent || intent.churchId !== batch.churchId || intent.batchId !== batch.batchId ||
          intent.sourceType !== "team_schedule" || intent.sourceId !== batch.scheduleId ||
          intent.memberId !== recipient.memberId) {
        return { errorMessage: "This approved message is no longer available." };
      }
      if (!ownsScheduleBatchLease(await getBatchForChurch(batch.batchId, batch.churchId), ownership)) return {};
      const result = await sendApprovedScheduleIntent({ batch, ownership, recipient });
      if ([401, 403].includes(result.statusCode)) return { ...result, pause: true };
      return result;
    },
    getRecipientState: (recipient, batch) => currentScheduleRecipientState(batch, recipient),
    createOwnerToken: () => randomBytes(24).toString("base64url"),
    logger,
  });

  const startScheduleBatchDispatcher = () => {
    if (isScheduleBulkDispatchReady()) scheduleBatchDispatcher.start();
  };
  const stopScheduleBatchDispatcher = (options) => scheduleBatchDispatcher.stop(options);

  const dispatchAutomatically = async ({ churchId: requestedChurchId, teamId: requestedTeamId,
    scheduleId: requestedScheduleId, action, claimToken, mode = "execute", runId = "",
    now = () => new Date(), smsRunContext: requestedSmsRunContext = null } = {}) => {
    const churchId = normalize(requestedChurchId || action?.churchId);
    const teamId = normalize(requestedTeamId || action?.teamId);
    const scheduleId = normalize(requestedScheduleId || action?.scheduleId);
    const smsCounts = {
      smsRecipientCount: 0, smsEligibleCount: 0, smsPreparedCount: 0, smsPendingCount: 0,
      smsQueuedCount: 0, smsAcceptedCount: 0, smsAcceptedSegmentCount: 0,
      smsDeliveredCount: 0, smsFailedCount: 0, smsRetryableFailureCount: 0,
      smsUncertainCount: 0, smsUncertainSegmentCount: 0, smsExcludedCount: 0,
      smsMissingConsentCount: 0, smsOptedOutCount: 0, smsNoMobileCount: 0,
      smsSharedNumberCount: 0, smsSegmentCount: 0, smsReviewRequiredCount: 0,
      smsFailureReasons: [],
    };
    const maxRecipients = maxAutomaticSmsRecipientsPerRun;
    const smsRunContext = requestedSmsRunContext || {
      smsBudget: createScheduleSmsRunBudget({ maxRecipients, maxSegments: maxRecipients * 3 }),
      audienceReadCache: new Map(),
    };
    const smsBudget = smsRunContext.smsBudget || createScheduleSmsRunBudget({
      maxRecipients, maxSegments: maxRecipients * 3,
    });
    const db = requireFirestore();
    if (!db || !churchId || !teamId || !scheduleId || !action?.actionId || !claimToken) {
      return { blocked: true, completed: false, reason: "Durable published schedule SMS delivery is unavailable.", ...smsCounts };
    }
    if (action.notificationChannels?.sms !== true || !action.smsAuthorization) {
      return { completed: true, skipped: true, lifecycle: "published_schedule_sms_not_authorized_at_publication", ...smsCounts };
    }
    const authorization = action.smsAuthorization;
    const initialAuthorization = await readAutomaticScheduleSmsAuthorization({
      churchId, teamId, scheduleId, actionId: action.actionId, claimToken, authorization,
      now, requireServerGate: mode === "live",
    });
    if (!initialAuthorization.eligible) {
      const configurationUnavailable = initialAuthorization.reasonCode === "configuration_unavailable";
      const obsolete = ["obsolete_publication", "obsolete_schedule", "obsolete_authorization"].includes(initialAuthorization.reasonCode);
      const staleClaim = initialAuthorization.reasonCode === "stale_claim";
      if (configurationUnavailable) {
        const attemptCount = Number(action.attemptCount || 1);
        const delay = Math.min(60 * 60 * 1000, 30_000 * (2 ** Math.max(0, attemptCount - 1)));
        return { blocked: true, completed: false, retryableFailure: true,
          failureClass: "configuration_unavailable",
          retryAt: new Date(now().getTime() + delay).toISOString(),
          reason: initialAuthorization.reason, ...smsCounts };
      }
      if (obsolete) return { completed: true, skipped: true,
        lifecycle: "published_schedule_sms_obsolete", reason: initialAuthorization.reason, ...smsCounts };
      if (staleClaim) return { blocked: true, completed: false, workDeferred: true,
        retryAt: new Date(now().getTime() + 30_000).toISOString(),
        reason: initialAuthorization.reason, ...smsCounts };
      return { reviewRequired: true, completed: false, reason: initialAuthorization.reason, ...smsCounts };
    }
    const schedule = initialAuthorization.schedule;
    const occurrencesById = new Map((schedule.occurrences || []).filter((occurrence) => {
      const startsAt = Date.parse(occurrence?.startsAt || "");
      return Number.isFinite(startsAt) && startsAt > now().getTime();
    }).map((occurrence) => [occurrence.occurrenceId, occurrence]));
    const upcomingAssignments = Object.fromEntries(Object.entries(schedule.assignments || {})
      .filter(([occurrenceId]) => occurrencesById.has(occurrenceId)));
    const assignedSlotCount = Object.values(upcomingAssignments).reduce((total, cells) =>
      total + Object.keys(cells || {}).length, 0);
    if (assignedSlotCount > 400) return { reviewRequired: true, completed: false,
      reason: "This schedule has more than 400 upcoming assignment slots. Reduce the audience before automatic SMS can be prepared.", ...smsCounts };
    const audienceSchedule = { ...schedule, occurrences: [...occurrencesById.values()], assignments: upcomingAssignments };
    const recipients = await prepareScheduleInitialSmsRecipients({ churchId, schedule: audienceSchedule,
      automatic: true, now, runCache: smsRunContext.audienceReadCache });
    if (recipients.length > 200) return { reviewRequired: true, completed: false,
      reason: "This schedule has more than 200 SMS recipient identities. Reduce the audience before automatic SMS can be prepared.",
      ...smsCounts, smsRecipientCount: recipients.length };
    smsCounts.smsRecipientCount = recipients.length;
    for (const row of recipients) {
      if (row.eligible) smsCounts.smsEligibleCount += 1;
      else {
        smsCounts.smsExcludedCount += 1;
        if (row.eligibilityStatus === "consent_needed") smsCounts.smsMissingConsentCount += 1;
        if (row.eligibilityStatus === "opted_out") smsCounts.smsOptedOutCount += 1;
        if (row.eligibilityStatus === "no_mobile") smsCounts.smsNoMobileCount += 1;
        if (row.exclusionKind === "shared_mobile_number") smsCounts.smsSharedNumberCount += 1;
      }
    }
    if (mode === "dry-run") return { completed: true, dryRun: true,
      lifecycle: "published_schedule_sms_dry_run", ...smsCounts };

    const assignmentSnapshotHash = publishedScheduleAssignmentSnapshotHash(schedule, hashValue);
    const prepared = [];
    const segmentCountFor = (intent) => Number(intent?.automaticAuthorization?.segmentCount) ||
      measureSmsMessage(intent?.message || "").segmentCount;
    for (const row of recipients) {
      if (!row.memberId) continue;
      const intentId = scheduleInitialIntentIdFor(churchId, scheduleId, row.memberId);
      const existing = await getDoc(COLLECTIONS.notificationIntents, intentId);
      const priorAttempt = existing?.attemptId
        ? await getDoc(COLLECTIONS.smsDeliveryAttempts, existing.attemptId) : null;
      if (existing && (existing.churchId !== churchId || existing.sourceType !== "team_schedule" ||
          existing.sourceId !== scheduleId || existing.memberId !== row.memberId ||
          existing.idempotencyKey !== scheduleInitialSmsIdempotencyKey(scheduleId, row.memberId))) {
        smsCounts.smsReviewRequiredCount += 1;
        continue;
      }
      const acceptedAttempt = existing?.providerAcceptedAttemptId
        ? await getDoc(COLLECTIONS.smsDeliveryAttempts, existing.providerAcceptedAttemptId) : null;
      const previousState = scheduleInitialDeliveryState(existing, priorAttempt, acceptedAttempt, now());
      const priorSegments = segmentCountFor(existing);
      if (previousState === "accepted") {
        smsCounts.smsAcceptedCount += 1;
        smsCounts.smsAcceptedSegmentCount += priorSegments;
        if ([priorAttempt, acceptedAttempt].some((attempt) => attempt?.status === "delivered")) smsCounts.smsDeliveredCount += 1;
        continue;
      }
      if (previousState === "uncertain") {
        smsCounts.smsUncertainCount += 1;
        smsCounts.smsUncertainSegmentCount += priorSegments;
        continue;
      }
      if (previousState === "review_required") { smsCounts.smsReviewRequiredCount += 1; continue; }
      if (!row.eligible) continue;
      if (previousState === "handled") { smsCounts.smsExcludedCount += 1; continue; }
      if (previousState === "retryable_waiting") {
        smsCounts.smsPreparedCount += 1;
        smsCounts.smsPendingCount += 1;
        smsCounts.smsSegmentCount += priorSegments;
        continue;
      }

      const context = await resolveScheduleNotificationContext({
        churchId, sourceType: "team_schedule", sourceId: scheduleId, memberId: row.memberId,
        intentType: "schedule_initial_notification", automaticAuthorization: { actionId: action.actionId },
      }, { preparePersonalAccess: true });
      const responseUrl = String(context?.responseUrl || "");
      if (!responseUrl || !/^https?:\/\/[^/]+\/s#v_[A-Za-z0-9_-]{32}$/.test(responseUrl)) {
        smsCounts.smsReviewRequiredCount += 1;
        continue;
      }
      const message = buildScheduleInitialSmsMessage({ churchName: context.church?.name,
        assignments: context.assignments, responseUrl, timeZone: context.serviceTimeZone, schedule: context.schedule });
      const measured = measureSmsMessage(message);
      if (!message || measured.characterCount > 460 || measured.segmentCount > 3) {
        smsCounts.smsReviewRequiredCount += 1;
        continue;
      }
      const savedAuthorization = {
        kind: "automatic", purpose: "schedule_initial_notification", churchId, teamId, scheduleId,
        memberId: row.memberId, actionId: action.actionId,
        publicationEventId: action.publicationEventId,
        publicationTransitionAt: action.publicationTransitionAt,
        assignmentSnapshotHash,
        authorizedBy: authorization.authorizedBy,
        authorizedAt: authorization.authorizedAt,
        activationBoundaryAt: authorization.activationBoundaryAt,
        authorizationRevision: authorization.authorizationRevision,
        settingsRevision: {
          church: authorization.churchSettingsRevision,
          team: authorization.teamSettingsRevision,
          channel: authorization.channelSettingsRevision,
          smsAuthorization: authorization.authorizationRevision,
        },
        churchSettingsRevision: authorization.churchSettingsRevision,
        teamSettingsRevision: authorization.teamSettingsRevision,
        channelSettingsRevision: authorization.channelSettingsRevision,
        effectiveChannel: authorization.effectiveChannel,
        responseUrl,
        destinationFingerprint: destinationFingerprintFor(row.phoneNumber),
        characterCount: measured.characterCount,
        segmentCount: measured.segmentCount,
      };
      const draft = existing ? { ...existing } : createNotificationIntent({
        churchId, intentType: "schedule_initial_notification", sourceType: "team_schedule",
        sourceId: scheduleId, sourceVersion: assignmentSnapshotHash, memberId: row.memberId,
        idempotencyKey: scheduleInitialSmsIdempotencyKey(scheduleId, row.memberId),
        message, now: nowIso(),
      });
      Object.assign(draft, {
        intentId, churchId, teamId, intentType: "schedule_initial_notification",
        sourceType: "team_schedule", sourceId: scheduleId, sourceVersion: assignmentSnapshotHash,
        memberId: row.memberId, idempotencyKey: scheduleInitialSmsIdempotencyKey(scheduleId, row.memberId),
        message, channel: "sms", status: "ready", outcome: "", approvalSnapshot: null,
        automaticAuthorization: savedAuthorization, updatedAt: nowIso(),
      });
      draft.createdAt ||= nowIso();
      const validated = await validateIntent(draft, { responseUrlOverride: responseUrl, requireMessagingReady: false });
      const payloadFingerprint = automaticScheduleSmsPayloadFingerprintFor({
        churchId, teamId, scheduleId, memberId: row.memberId, message: validated.message,
        sourceFingerprint: validated.sourceFingerprint,
        destinationFingerprint: destinationFingerprintFor(validated.phoneNumber), assignmentSnapshotHash,
      });
      draft.automaticAuthorization = { ...savedAuthorization, payloadFingerprint,
        sourceFingerprint: validated.sourceFingerprint };
      draft.sourceFingerprint = validated.sourceFingerprint;

      const ref = db.collection(COLLECTIONS.notificationIntents).doc(intentId);
      const persisted = await db.runTransaction(async (transaction) => {
        const currentSnapshot = await transaction.get(ref);
        const current = currentSnapshot.exists ? { intentId: currentSnapshot.id, ...currentSnapshot.data() } : null;
        const currentAuthorization = await readAutomaticScheduleSmsAuthorization({
          churchId, teamId, scheduleId, actionId: action.actionId, claimToken, authorization,
          now, requireServerGate: mode === "live", transaction,
          read: async (collection, id) => {
            const snapshot = await transaction.get(db.collection(collection).doc(id));
            return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
          },
        });
        if (!currentAuthorization.eligible || currentAuthorization.action?.claimToken !== claimToken) return { state: "stale" };
        if (current && (current.churchId !== churchId || current.sourceType !== "team_schedule" ||
            current.sourceId !== scheduleId || current.memberId !== row.memberId ||
            current.idempotencyKey !== draft.idempotencyKey)) return { state: "conflict" };
        if (current) {
          const currentAttempt = current.attemptId
            ? await transaction.get(db.collection(COLLECTIONS.smsDeliveryAttempts).doc(current.attemptId)) : null;
          const accepted = current.providerAcceptedAttemptId
            ? await transaction.get(db.collection(COLLECTIONS.smsDeliveryAttempts).doc(current.providerAcceptedAttemptId)) : null;
          const state = scheduleInitialDeliveryState(current,
            currentAttempt?.exists ? currentAttempt.data() : null, accepted?.exists ? accepted.data() : null, now());
          if (["accepted", "uncertain", "handled", "review_required", "retryable_waiting"].includes(state)) return { state };
        }
        const next = { ...draft,
          ...(current?.batchId ? { batchId: current.batchId } : {}),
          ...(current?.attemptId ? { attemptId: current.attemptId } : {}),
          createdAt: current?.createdAt || draft.createdAt, updatedAt: nowIso() };
        transaction.set(ref, next, { merge: false });
        return { state: "queued" };
      });
      if (persisted.state === "stale") return { reviewRequired: true, completed: false,
        reason: "The published schedule SMS authorization changed while work was being prepared.", ...smsCounts };
      if (persisted.state === "conflict") { smsCounts.smsReviewRequiredCount += 1; continue; }
      if (persisted.state === "accepted") {
        smsCounts.smsAcceptedCount += 1;
        smsCounts.smsAcceptedSegmentCount += measured.segmentCount;
        continue;
      }
      if (persisted.state === "uncertain") {
        smsCounts.smsUncertainCount += 1;
        smsCounts.smsUncertainSegmentCount += measured.segmentCount;
        continue;
      }
      if (persisted.state === "handled") { smsCounts.smsExcludedCount += 1; continue; }
      if (persisted.state === "review_required") { smsCounts.smsReviewRequiredCount += 1; continue; }
      if (persisted.state === "retryable_waiting") {
        smsCounts.smsPreparedCount += 1;
        smsCounts.smsPendingCount += 1;
        smsCounts.smsSegmentCount += measured.segmentCount;
        continue;
      }
      smsCounts.smsPreparedCount += 1;
      smsCounts.smsPendingCount += 1;
      smsCounts.smsSegmentCount += measured.segmentCount;
      prepared.push({ intentId, memberId: row.memberId, payloadFingerprint, segmentCount: measured.segmentCount });
    }

    smsCounts.smsQueuedCount = smsCounts.smsPendingCount;
    if (mode !== "live") return { completed: false, preparedOnly: true, workDeferred: true,
      lifecycle: "published_schedule_sms_prepared", ...smsCounts };
    if (!automaticSmsDeliveryEnabled || !isScheduleBulkDispatchReady()) return {
      blocked: true, completed: false, retryableFailure: true,
      retryAt: new Date(now().getTime() + Math.min(60 * 60 * 1000,
        30_000 * (2 ** Math.max(0, Number(action.attemptCount || 1) - 1)))).toISOString(),
      reason: !automaticSmsDeliveryEnabled ? "The SCHEDULING_AUTOMATION_SMS_ENABLED server gate is off."
        : scheduleSmsDispatchConfig.readinessMessage || SCHEDULE_SMS_NOT_READY_ERROR,
      ...smsCounts,
    };
    const candidates = [];
    let deferredCount = 0;
    for (const candidate of prepared) {
      if (candidates.length < maxRecipients && smsBudget.reserve(candidate.segmentCount)) candidates.push(candidate);
      else deferredCount += 1;
    }
    const sendResults = await mapWithConcurrency(candidates,
      Math.min(2, Number(scheduleSmsDispatchConfig.maxConcurrentProviderRequests || 1)), async (candidate) => {
        const captured = { statusCode: 200, body: null,
          json(body) { this.body = body; return body; },
          status(value) { this.statusCode = value; return this; } };
        await scheduleSmsProviderGovernor.run({ segmentCount: candidate.segmentCount, operation: async () => {
          await sendIntentOperation({ churchId, intentId: candidate.intentId, confirmed: true,
            approvalVersion: candidate.payloadFingerprint, backgroundContext: {
              kind: "automatic_schedule", actionId: action.actionId,
              publicationEventId: action.publicationEventId, payloadFingerprint: candidate.payloadFingerprint,
              claimToken, purpose: "schedule_initial_notification",
            }, res: captured });
        } });
        return { candidate, result: captured };
      });
    let retryAt = null;
    let retryableFailure = false;
    for (const { candidate, result } of sendResults) {
      const subtractPending = () => {
        smsCounts.smsPendingCount = Math.max(0, smsCounts.smsPendingCount - 1);
        smsCounts.smsSegmentCount = Math.max(0, smsCounts.smsSegmentCount - candidate.segmentCount);
      };
      if (result.body?.success === true) {
        smsCounts.smsAcceptedCount += 1;
        smsCounts.smsAcceptedSegmentCount += candidate.segmentCount;
        if (result.body.attempt?.status === "delivered") smsCounts.smsDeliveredCount += 1;
        subtractPending();
      }
      else if (result.body?.outcome === "unknown" || result.statusCode === 202) {
        smsCounts.smsUncertainCount += 1;
        smsCounts.smsUncertainSegmentCount += candidate.segmentCount;
        subtractPending();
      } else if (result.body?.retryableFailure === true) {
        smsCounts.smsFailedCount += 1;
        smsCounts.smsRetryableFailureCount += 1;
        retryableFailure = true;
        const candidateRetryAt = Date.parse(result.body.retryAt || "");
        if (Number.isFinite(candidateRetryAt) && (!retryAt || candidateRetryAt < Date.parse(retryAt))) {
          retryAt = new Date(candidateRetryAt).toISOString();
        }
      } else {
        smsCounts.smsFailedCount += 1;
        smsCounts.smsReviewRequiredCount += 1;
        subtractPending();
        const reason = normalize(result.body?.errorMessage).slice(0, 240);
        if (reason) smsCounts.smsFailureReasons.push(reason);
      }
    }
    smsCounts.smsFailureReasons = [...new Set(smsCounts.smsFailureReasons)];
    if (deferredCount > 0) {
      const budgetRetryAt = new Date(now().getTime() + 30_000).toISOString();
      if (!retryAt || Date.parse(budgetRetryAt) < Date.parse(retryAt)) retryAt = budgetRetryAt;
    }
    smsCounts.smsQueuedCount = smsCounts.smsPendingCount;
    const hasPending = smsCounts.smsPendingCount > 0;
    const hasTerminalReview = smsCounts.smsReviewRequiredCount > 0 || smsCounts.smsUncertainCount > 0;
    const completed = !hasPending && !hasTerminalReview;
    const reviewRequired = !hasPending && hasTerminalReview;
    return { completed, reviewRequired, retryableFailure,
      workDeferred: deferredCount > 0,
      ...(retryAt ? { retryAt } : {}),
      lifecycle: completed ? "published_schedule_sms_complete"
        : reviewRequired ? "published_schedule_sms_review_required" : "published_schedule_sms_pending",
      ...smsCounts };
  };

  const dispatchAvailabilityAutomatically = async ({ churchId: requestedChurchId, teamId: requestedTeamId,
    cycle, formId: requestedFormId, purpose, action, claimToken, mode = "execute", runId = "",
    now = () => new Date(), smsRunContext: requestedSmsRunContext = null } = {}) => {
    const churchId = normalize(requestedChurchId || action?.churchId);
    const teamId = normalize(requestedTeamId || action?.teamId);
    const cycleId = normalize(cycle?.cycleId || action?.cycleId);
    const formId = normalize(requestedFormId || action?.relatedFormId);
    const intentType = purpose === "availability_follow_up" ? "availability_reminder" : "availability_request";
    const emptyCounts = {
      smsRecipientCount: 0, smsEligibleCount: 0, smsPreparedCount: 0, smsPendingCount: 0,
      smsQueuedCount: 0, smsAcceptedCount: 0, smsAcceptedSegmentCount: 0, smsDeliveredCount: 0,
      smsFailedCount: 0, smsRetryableFailureCount: 0, smsUncertainCount: 0, smsUncertainSegmentCount: 0,
      smsExcludedCount: 0, smsMissingConsentCount: 0, smsOptedOutCount: 0, smsNoMobileCount: 0,
      smsSharedNumberCount: 0, smsSegmentCount: 0, smsReviewRequiredCount: 0,
      smsFailureReasons: [], smsInitialNotificationNotAcceptedCount: 0,
      smsInitialNotificationUncertainCount: 0, smsLateInitialNotificationSkippedCount: 0,
    };
    const result = (values = {}) => ({ ...emptyCounts, ...values });
    if (mode === "dry-run") return { completed: true, dryRun: true,
      lifecycle: "availability_sms_dry_run", ...result() };
    const db = requireFirestore();
    if (!db || !churchId || !teamId || !cycleId || !formId || !action?.actionId || !claimToken ||
        !["availability_request", "availability_follow_up"].includes(purpose)) {
      return { blocked: true, completed: false, reason: "Durable availability SMS delivery is unavailable.", ...result() };
    }
    const authorizationDocs = await Promise.all([
      getDoc(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId })),
      getDoc(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId, teamId })),
    ]);
    const [defaults, override] = authorizationDocs;
    const effectiveChannel = resolveAvailabilityNotificationChannel({ defaults, override, purpose });
    if (!publishedScheduleNotificationChannelIncludes(effectiveChannel, "sms")) {
      return { completed: true, skipped: true, lifecycle: "availability_sms_channel_not_selected", ...result() };
    }
    if (!defaults || defaults.availabilityAutomationEnabled !== true || defaults.automaticSmsDeliveryEnabled !== true ||
        !String(defaults.automaticSmsDeliveryAuthorizedBy || "").trim() ||
        !Number.isFinite(Date.parse(defaults.automaticSmsDeliveryAuthorizedAt || defaults.automaticSmsDeliveryActivatedAt || ""))) {
      return { blocked: true, completed: false, waitingForAuthorization: true,
        reason: "Church administrator authorization for automatic SMS is required.", ...result() };
    }
    const [claimedAction, savedCycle, church, team] = await Promise.all([
      getDoc(COLLECTIONS.teamSchedulingActions, action.actionId),
      getDoc(COLLECTIONS.teamSchedulingCycles, cycleId),
      getDoc(COLLECTIONS.churches, churchId),
      getDoc(COLLECTIONS.teams, teamId),
    ]);
    if (!claimedAction || claimedAction.churchId !== churchId || claimedAction.teamId !== teamId ||
        claimedAction.cycleId !== cycleId || claimedAction.state !== "claimed" || claimedAction.claimToken !== claimToken ||
        Date.parse(claimedAction.claimExpiresAt || "") <= now().getTime() ||
        !Number.isFinite(Date.parse(claimedAction.dueAt || "")) || Date.parse(claimedAction.dueAt || "") > now().getTime() ||
        !savedCycle || savedCycle.churchId !== churchId || savedCycle.teamId !== teamId || !savedCycle.automationEnabled ||
        !church || church.archivedAt || (church.status && church.status !== "active") ||
        !team || team.churchId !== churchId || team.archivedAt) {
      return { blocked: true, completed: false, workDeferred: true,
        retryAt: new Date(now().getTime() + 30_000).toISOString(),
        reason: "The availability SMS action is no longer current.", ...result() };
    }
    const smsActivation = Date.parse(defaults.automaticSmsDeliveryActivatedAt || "");
    const actionDueAt = Date.parse(action.dueAt || "");
    if (!Number.isFinite(smsActivation) || !Number.isFinite(actionDueAt) || actionDueAt < smsActivation) {
      return { completed: true, skipped: true, lifecycle: "availability_sms_historical_backfill_withheld",
        reason: "This availability action predates automatic SMS authorization; no historical SMS was sent.", ...result() };
    }
    const authorizationBase = {
      kind: "automatic_availability", purpose, churchId, teamId, cycleId, formId,
      authorizedBy: defaults.automaticSmsDeliveryAuthorizedBy,
      authorizedAt: defaults.automaticSmsDeliveryAuthorizedAt || defaults.automaticSmsDeliveryActivatedAt,
      activationBoundaryAt: defaults.automaticSmsDeliveryActivatedAt,
      authorizationRevision: Number(defaults.automaticSmsDeliveryAuthorizationRevision || 0),
      effectiveChannel,
      settingsRevision: {
        church: Number(defaults.revision || 0),
        team: Number(override?.revision || 0),
        channel: Number(defaults[`${purpose === "availability_follow_up" ? "availabilityFollowUp" : "availabilityRequest"}NotificationChannelRevision`] || 0),
        teamChannel: Number(override?.[`${purpose === "availability_follow_up" ? "availabilityFollowUp" : "availabilityRequest"}NotificationChannelRevision`] || 0),
        smsAuthorization: Number(defaults.automaticSmsDeliveryAuthorizationRevision || 0),
      },
    };
    if (mode === "live" && (!automaticSmsDeliveryEnabled || !isScheduleBulkDispatchReady())) {
      return { blocked: true, completed: false, retryableFailure: true,
        retryAt: new Date(now().getTime() + 30_000).toISOString(),
        reason: !automaticSmsDeliveryEnabled ? "The SCHEDULING_AUTOMATION_SMS_ENABLED server gate is off."
          : scheduleSmsDispatchConfig.readinessMessage || SCHEDULE_SMS_NOT_READY_ERROR, ...result() };
    }
    const form = await getDoc(COLLECTIONS.teamIntakeForms, formId);
    if (!form || form.churchId !== churchId || form.archivedAt || !form.active || form.purpose !== "team_availability" ||
        (form.schedulingCycleId && form.schedulingCycleId !== cycleId)) {
      return { reviewRequired: true, completed: false, reason: "The authoritative availability form is unavailable.", ...result() };
    }
    const recipientQuery = db.collection(COLLECTIONS.teamIntakeRecipients)
      .where("churchId", "==", churchId).where("formId", "==", formId);
    const recipientDocs = [];
    let pageCursor = null;
    const pageLimit = 200;
    while (recipientDocs.length < 1000) {
      let query = recipientQuery.limit(Math.min(pageLimit, 1000 - recipientDocs.length));
      if (pageCursor) query = query.startAfter(pageCursor);
      const page = await query.get();
      if (page.empty) break;
      recipientDocs.push(...page.docs);
      pageCursor = page.docs.at(-1);
      if (page.size < pageLimit) break;
    }
    if (recipientDocs.length >= 1000) {
      return { reviewRequired: true, completed: false,
        reason: "This availability form exceeds the bounded automatic SMS audience read. Review recipients before sending.",
        ...result({ smsRecipientCount: recipientDocs.length }) };
    }
    const scopedRecipients = [];
    let revokedRecipientCount = 0;
    for (const doc of recipientDocs) {
      const recipient = { recipientId: doc.id, ...doc.data() };
      if (recipient.revokedAt) { revokedRecipientCount += 1; continue; }
      if (recipient.churchId !== churchId || recipient.formId !== formId || !recipient.memberId) continue;
      if (await isAvailabilityRecipientInFormScope({ churchId, formId, recipientId: recipient.recipientId, memberId: recipient.memberId })) {
        scopedRecipients.push(recipient);
      }
    }
    const purposeResult = await prepareAvailabilityNotificationRecipients({
      churchId, formId, memberIds: [...new Set(scopedRecipients.map((row) => row.memberId))],
      purpose: intentType, audienceType: purpose === "availability_request" ? "not_contacted" : "nonresponders",
      actorUid: "scheduling-automation", channel: "sms", skipResponseDeadlineCheck: true,
    });
    const rows = purposeResult.results || [];
    let counts = result({ smsRecipientCount: rows.length + revokedRecipientCount,
      smsExcludedCount: revokedRecipientCount });
    const candidates = [];
    const retryTimes = [];
    const deadlineAt = Date.parse(cycle?.deadlines?.availabilityResponse?.dueAt || "");
    const intervalMs = Math.max(1, Number(cycle.effectiveConfiguration?.followUpAfterDays || 3)) * 24 * 60 * 60 * 1000;
    const periodDate = new Date(`${cycle.periodId}-01T12:00:00.000Z`);
    const periodLabel = Number.isNaN(periodDate.getTime()) ? ""
      : new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(periodDate);
    const deadlineDate = String(cycle.deadlines?.availabilityResponse?.localDate ||
      form.responseDeadline || form.endDate || "");
    const responseDeadlineLabel = /^\d{4}-\d{2}-\d{2}$/.test(deadlineDate)
      ? new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" })
          .format(new Date(`${deadlineDate}T12:00:00.000Z`)) : "";
    for (const row of rows) {
      const recipientId = normalize(row.recipientId || row.recipient?.recipientId);
      const memberId = normalize(row.memberId || row.member?.memberId);
      if (!recipientId || !memberId) continue;
      if (row.eligible) counts.smsEligibleCount += 1;
      else {
        counts.smsExcludedCount += 1;
        const reason = normalize(row.eligibilityStatus || row.exclusionReason);
        if (reason === "consent_needed") counts.smsMissingConsentCount += 1;
        if (reason === "opted_out") counts.smsOptedOutCount += 1;
        if (reason === "no_mobile") counts.smsNoMobileCount += 1;
        continue;
      }
      const history = await getAvailabilityRequestHistory({ churchId, formId, recipientId });
      const selectedDualChannelInitial = purpose === "availability_request" && effectiveChannel === "both";
      const smsInitialHandled = history.hasAcceptedInitialSmsRequest || history.hasUncertainInitialSmsRequest;
      const priorReminderHandled = history.hasAcceptedSmsReminder || history.hasUncertainSmsReminder ||
        (!selectedDualChannelInitial && (history.hasAcceptedEmailReminder || history.hasUncertainEmailReminder));
      const priorEmailInitialHandled = history.hasAcceptedInitialEmailRequest || history.hasUncertainInitialEmailRequest;
      if (purpose === "availability_request" && (smsInitialHandled || priorReminderHandled ||
          (!selectedDualChannelInitial && priorEmailInitialHandled))) {
        if (history.hasAcceptedInitialSmsRequest || history.hasAcceptedSmsReminder) counts.smsAcceptedCount += 1;
        else if (history.hasUncertainInitialSmsRequest || history.hasUncertainSmsReminder) {
          counts.smsUncertainCount += 1;
          counts.smsUncertainSegmentCount += 1;
        } else counts.smsExcludedCount += 1;
        continue;
      }
      let initialAcceptedAt = "";
      if (purpose === "availability_follow_up") {
        const selectedDualChannelFollowUp = effectiveChannel === "both";
        if (history.hasAcceptedSmsReminder || history.hasUncertainSmsReminder ||
            (!selectedDualChannelFollowUp && (history.hasAcceptedEmailReminder || history.hasUncertainEmailReminder))) {
          if (history.hasAcceptedSmsReminder || history.hasAcceptedEmailReminder) counts.smsAcceptedCount += 1;
          else { counts.smsUncertainCount += 1; counts.smsUncertainSegmentCount += 1; }
          continue;
        }
        const [emailInitialContact, initialAction] = await Promise.all([
          getAvailabilityEmailInitialAcceptance({ churchId, cycleId, formId, recipientId }),
          getDoc(COLLECTIONS.teamSchedulingActions, schedulingActionIdFor(cycleId, "availability_email_delivery")),
        ]);
        const acceptedTimes = [history.initialAcceptedAt, emailInitialContact?.acceptedAt]
          .map((value) => Date.parse(value || "")).filter(Number.isFinite);
        initialAcceptedAt = acceptedTimes.length ? new Date(Math.max(...acceptedTimes)).toISOString() : "";
        const acceptedAtMs = Date.parse(initialAcceptedAt);
        if (!Number.isFinite(acceptedAtMs)) {
          if (history.hasUncertainInitialSmsRequest || emailInitialContact?.status === "uncertain" ||
              initialAction?.state === "review_required") {
            counts.smsInitialNotificationUncertainCount += 1;
            counts.smsUncertainCount += 1;
            counts.smsReviewRequiredCount += 1;
          } else if (emailInitialContact?.status === "pending" || history.hasPendingInitialRequest ||
              ["planned", "pending", "claimed", "retryable_failure"].includes(initialAction?.state)) {
            counts.smsPendingCount += 1;
            retryTimes.push(now().getTime() + 60_000);
          } else counts.smsInitialNotificationNotAcceptedCount += 1;
          continue;
        }
        const eligibleAt = acceptedAtMs + intervalMs;
        if (!Number.isFinite(deadlineAt) || eligibleAt >= deadlineAt) {
          counts.smsLateInitialNotificationSkippedCount += 1;
          continue;
        }
        if (now().getTime() < eligibleAt) {
          retryTimes.push(eligibleAt);
          counts.smsPendingCount += 1;
          continue;
        }
      }
      const intentId = intentIdFor(hashValue, churchId,
        `automatic_availability_sms|${cycleId}|${formId}|${recipientId}|${purpose}`);
      const existing = await getDoc(COLLECTIONS.notificationIntents, intentId);
      if (existing && (existing.churchId !== churchId || existing.sourceType !== "team_intake_recipient" ||
          existing.formId !== formId || existing.recipientId !== recipientId || existing.memberId !== memberId ||
          existing.intentType !== intentType)) {
        counts.smsReviewRequiredCount += 1;
        continue;
      }
      if (existing?.status === "sent" || existing?.providerAcceptedAttemptId) {
        counts.smsAcceptedCount += 1;
        const attempt = existing.attemptId ? await getDoc(COLLECTIONS.smsDeliveryAttempts, existing.attemptId) : null;
        const segments = Number(existing.automaticAuthorization?.segmentCount || attempt?.messageSegmentCount || measureSmsMessage(existing.message).segmentCount);
        counts.smsAcceptedSegmentCount += segments;
        if (attempt?.status === "delivered") counts.smsDeliveredCount += 1;
        continue;
      }
      if (["unknown", "sending", "review_required"].includes(existing?.status)) {
        if (existing.status === "unknown" || existing.status === "sending") {
          counts.smsUncertainCount += 1;
          counts.smsUncertainSegmentCount += measureSmsMessage(existing.message || "").segmentCount;
        } else counts.smsReviewRequiredCount += 1;
        continue;
      }
      if (existing?.automaticRetryAt && Date.parse(existing.automaticRetryAt) > now().getTime()) {
        retryTimes.push(Date.parse(existing.automaticRetryAt));
        counts.smsPendingCount += 1;
        counts.smsSegmentCount += measureSmsMessage(existing.message || "").segmentCount;
        continue;
      }
      if (existing?.status === "retryable_failure" && Number(existing.automaticRetryCount || 0) >= AUTOMATIC_SCHEDULE_SMS_MAX_ATTEMPTS) {
        counts.smsReviewRequiredCount += 1;
        continue;
      }
      const context = await resolveAvailabilityNotificationContext({
        churchId, sourceType: "team_intake_recipient", sourceId: recipientId,
        recipientId, formId, memberId, intentType, audienceType: purpose === "availability_request" ? "not_contacted" : "nonresponders",
        automaticAuthorization: { kind: "automatic_availability" },
      });
      if (!context?.publicUrl || context.recipient?.revokedAt || context.recipient?.respondedAt ||
          (context.recipient?.recipientId && context.recipient.recipientId !== recipientId)) {
        counts.smsExcludedCount += 1;
        continue;
      }
      const message = buildTeamIntakeSms({ churchName: context.church?.name, formName: form.name,
        publicUrl: context.publicUrl, intentType,
        collectsAvailability: intakeFormCollectsServiceAvailability(form.enabledFields, form.availabilityOccurrences),
        periodLabel, responseDeadline: responseDeadlineLabel }).body;
      const measured = measureSmsMessage(message);
      if (!message || measured.characterCount > 460 || measured.segmentCount > 3) {
        counts.smsReviewRequiredCount += 1;
        continue;
      }
      const savedAuthorization = {
        ...authorizationBase, memberId, recipientId, actionId: action.actionId,
        periodLabel, responseDeadlineLabel, responseUrl: context.publicUrl,
        destinationFingerprint: destinationFingerprintFor(row.phoneNumber),
        segmentCount: measured.segmentCount, characterCount: measured.characterCount,
      };
      const draft = existing ? { ...existing } : createNotificationIntent({
        churchId, intentType, sourceType: "team_intake_recipient", sourceId: recipientId,
        formId, recipientId, memberId, idempotencyKey: `automatic_availability_sms|${cycleId}|${formId}|${recipientId}|${purpose}`,
        audienceType: purpose === "availability_request" ? "not_contacted" : "nonresponders",
        message, now: nowIso(),
      });
      Object.assign(draft, {
        intentId, churchId, teamId, cycleId, intentType, sourceType: "team_intake_recipient",
        sourceId: recipientId, formId, recipientId, memberId, message, channel: "sms",
        status: "ready", outcome: "", approvalSnapshot: null,
        automaticAuthorization: savedAuthorization, updatedAt: nowIso(),
      });
      draft.createdAt ||= nowIso();
      let validated;
      try {
        validated = await validateIntent(draft, { requireMessagingReady: mode === "live" });
      } catch (error) {
        counts.smsExcludedCount += 1;
        const reason = normalize(error?.message);
        if (/shared by more than one/i.test(reason)) counts.smsSharedNumberCount += 1;
        else if (/opted out/i.test(reason)) counts.smsOptedOutCount += 1;
        else if (/consent/i.test(reason)) counts.smsMissingConsentCount += 1;
        else if (/valid mobile|mobile number/i.test(reason)) counts.smsNoMobileCount += 1;
        if (reason && counts.smsFailureReasons.length < 5) counts.smsFailureReasons.push(reason.slice(0, 200));
        continue;
      }
      const payloadFingerprint = automaticAvailabilitySmsPayloadFingerprintFor({
        churchId, teamId, cycleId, formId, recipientId, purpose, memberId,
        message: validated.message, sourceFingerprint: validated.sourceFingerprint,
        destinationFingerprint: destinationFingerprintFor(validated.phoneNumber),
      });
      draft.automaticAuthorization = { ...savedAuthorization, payloadFingerprint,
        sourceFingerprint: validated.sourceFingerprint };
      draft.sourceFingerprint = validated.sourceFingerprint;
      const intentRef = db.collection(COLLECTIONS.notificationIntents).doc(intentId);
      const persisted = await db.runTransaction(async (transaction) => {
        const currentSnapshot = await transaction.get(intentRef);
        const current = currentSnapshot.exists ? { intentId: currentSnapshot.id, ...currentSnapshot.data() } : null;
        const currentAuthorization = await readAutomaticAvailabilitySmsAuthorization({
          churchId, teamId, cycleId, formId, recipientId, actionId: action.actionId,
          claimToken, authorization: draft.automaticAuthorization, purpose, now,
          requireServerGate: mode === "live", transaction,
          read: async (collection, id) => {
            const snapshot = await transaction.get(db.collection(collection).doc(id));
            return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
          },
        });
        if (!currentAuthorization.eligible) return { state: currentAuthorization.reasonCode || "stale" };
        if (current && (current.churchId !== churchId || current.sourceType !== "team_intake_recipient" ||
            current.formId !== formId || current.recipientId !== recipientId || current.memberId !== memberId || current.intentType !== intentType)) {
          return { state: "conflict" };
        }
        if (current?.status === "sent" || current?.providerAcceptedAttemptId) return { state: "accepted" };
        if (["unknown", "sending"].includes(current?.status)) return { state: "uncertain" };
        if (current?.status === "review_required") return { state: "review_required" };
        if (current?.automaticRetryAt && Date.parse(current.automaticRetryAt) > now().getTime()) {
          return { state: "retryable_waiting", retryAt: current.automaticRetryAt };
        }
        const next = { ...draft, ...(current?.batchId ? { batchId: current.batchId } : {}),
          ...(current?.attemptId ? { attemptId: current.attemptId } : {}),
          automaticRetryCount: Number(current?.automaticRetryCount || 0),
          automaticRetryWindowStartedAt: current?.automaticRetryWindowStartedAt || "",
          createdAt: current?.createdAt || draft.createdAt, updatedAt: nowIso() };
        transaction.set(intentRef, next, { merge: false });
        return { state: "queued" };
      });
      if (persisted.state === "conflict" || persisted.state === "recipient_ineligible" || persisted.state === "obsolete_authorization") {
        counts.smsReviewRequiredCount += 1;
        continue;
      }
      if (persisted.state === "accepted") { counts.smsAcceptedCount += 1; counts.smsAcceptedSegmentCount += measured.segmentCount; continue; }
      if (persisted.state === "uncertain") { counts.smsUncertainCount += 1; counts.smsUncertainSegmentCount += measured.segmentCount; continue; }
      if (persisted.state === "review_required") { counts.smsReviewRequiredCount += 1; continue; }
      if (persisted.state === "retryable_waiting") {
        counts.smsPendingCount += 1; counts.smsSegmentCount += measured.segmentCount;
        retryTimes.push(Date.parse(persisted.retryAt || ""));
        continue;
      }
      counts.smsPreparedCount += 1;
      counts.smsPendingCount += 1;
      counts.smsSegmentCount += measured.segmentCount;
      candidates.push({ intentId, memberId, segmentCount: measured.segmentCount, payloadFingerprint });
    }
    counts.smsFailureReasons = [...new Set(counts.smsFailureReasons)];
    counts.smsQueuedCount = counts.smsPendingCount;
    if (mode !== "live") return { completed: false, preparedOnly: true, workDeferred: counts.smsPendingCount > 0,
      lifecycle: "availability_sms_prepared", ...counts,
      ...(retryTimes.length ? { retryAt: new Date(Math.min(...retryTimes.filter(Number.isFinite))).toISOString() } : {}) };
    if (!automaticSmsDeliveryEnabled || !isScheduleBulkDispatchReady()) {
      return { blocked: true, completed: false, retryableFailure: true,
        retryAt: new Date(now().getTime() + 30_000).toISOString(),
        reason: !automaticSmsDeliveryEnabled ? "The SCHEDULING_AUTOMATION_SMS_ENABLED server gate is off."
          : scheduleSmsDispatchConfig.readinessMessage || SCHEDULE_SMS_NOT_READY_ERROR, ...counts };
    }
    const smsRunContext = requestedSmsRunContext || createAutomaticScheduleSmsRunContext();
    const smsBudget = smsRunContext.smsBudget || createScheduleSmsRunBudget({ maxRecipients: maxAutomaticSmsRecipientsPerRun,
      maxSegments: maxAutomaticSmsRecipientsPerRun * 3 });
    const preparedToSend = [];
    let budgetDeferred = false;
    for (const candidate of candidates) {
      if (preparedToSend.length < maxAutomaticSmsRecipientsPerRun && smsBudget.reserve(candidate.segmentCount)) preparedToSend.push(candidate);
      else budgetDeferred = true;
    }
    const results = await mapWithConcurrency(preparedToSend,
      Math.min(2, Number(scheduleSmsDispatchConfig.maxConcurrentProviderRequests || 1)), async (candidate) => {
        const captured = { statusCode: 200, body: null,
          json(body) { this.body = body; return body; },
          status(value) { this.statusCode = value; return this; } };
        await scheduleSmsProviderGovernor.run({ segmentCount: candidate.segmentCount, operation: async () => {
          await sendIntentOperation({ churchId, intentId: candidate.intentId, confirmed: true,
            approvalVersion: candidate.payloadFingerprint, backgroundContext: {
              kind: "automatic_availability", actionId: action.actionId, purpose, cycleId, formId,
              payloadFingerprint: candidate.payloadFingerprint, claimToken, now,
            }, res: captured });
        } });
        return { candidate, response: captured };
      });
    let retryAt = retryTimes.filter(Number.isFinite).sort((a, b) => a - b)[0] || null;
    let retryableFailure = false;
    for (const { candidate, response } of results) {
      if (response.body?.success === true) {
        counts.smsAcceptedCount += 1;
        counts.smsAcceptedSegmentCount += candidate.segmentCount;
        if (response.body.attempt?.status === "delivered") counts.smsDeliveredCount += 1;
        counts.smsPendingCount = Math.max(0, counts.smsPendingCount - 1);
        counts.smsSegmentCount = Math.max(0, counts.smsSegmentCount - candidate.segmentCount);
      } else if (response.body?.outcome === "unknown" || response.statusCode === 202) {
        counts.smsUncertainCount += 1;
        counts.smsUncertainSegmentCount += candidate.segmentCount;
        counts.smsPendingCount = Math.max(0, counts.smsPendingCount - 1);
        counts.smsSegmentCount = Math.max(0, counts.smsSegmentCount - candidate.segmentCount);
      } else if (response.body?.retryableFailure === true) {
        counts.smsFailedCount += 1;
        counts.smsRetryableFailureCount += 1;
        retryableFailure = true;
        const next = Date.parse(response.body.retryAt || "");
        if (Number.isFinite(next) && (!retryAt || next < retryAt)) retryAt = next;
      } else {
        counts.smsFailedCount += 1;
        counts.smsReviewRequiredCount += 1;
        counts.smsPendingCount = Math.max(0, counts.smsPendingCount - 1);
        counts.smsSegmentCount = Math.max(0, counts.smsSegmentCount - candidate.segmentCount);
        const reason = normalize(response.body?.errorMessage).slice(0, 240);
        if (reason) counts.smsFailureReasons.push(reason);
      }
    }
    if (budgetDeferred) {
      const budgetRetryAt = now().getTime() + 30_000;
      if (!retryAt || budgetRetryAt < retryAt) retryAt = budgetRetryAt;
    }
    counts.smsFailureReasons = [...new Set(counts.smsFailureReasons)];
    counts.smsQueuedCount = counts.smsPendingCount;
    const complete = counts.smsPendingCount === 0 && counts.smsUncertainCount === 0 && counts.smsReviewRequiredCount === 0;
    return { completed: complete, reviewRequired: !counts.smsPendingCount &&
        (counts.smsUncertainCount > 0 || counts.smsReviewRequiredCount > 0), retryableFailure,
      workDeferred: budgetDeferred || counts.smsPendingCount > 0,
      ...(retryAt ? { retryAt: new Date(retryAt).toISOString() } : {}),
      lifecycle: complete ? "availability_sms_complete"
        : counts.smsReviewRequiredCount || counts.smsUncertainCount ? "availability_sms_review_required" : "availability_sms_pending",
      ...counts };
  };

  const dispatchSchedulingAssignmentSms = async ({ churchId: requestedChurchId, teamId: requestedTeamId,
    action, claimToken, purpose, slots = [], messageBody = "", mode = "execute", runId = "",
    now = () => new Date(), smsRunContext: requestedSmsRunContext = null } = {}) => {
    const churchId = normalize(requestedChurchId || action?.churchId);
    const teamId = normalize(requestedTeamId || action?.teamId);
    const scheduleId = normalize(action?.scheduleId);
    const memberId = normalize(action?.recipientId);
    const expectedType = purpose === "assignment_confirmation_follow_up"
      ? "assignment_confirmation_follow_up" : "upcoming_service_reminder";
    const counts = { smsRecipientCount: 1, smsEligibleCount: 0, smsPreparedCount: 0, smsPendingCount: 0,
      smsQueuedCount: 0, smsAcceptedCount: 0, smsAcceptedSegmentCount: 0, smsDeliveredCount: 0,
      smsFailedCount: 0, smsRetryableFailureCount: 0, smsUncertainCount: 0, smsUncertainSegmentCount: 0,
      smsExcludedCount: 0, smsMissingConsentCount: 0, smsOptedOutCount: 0, smsNoMobileCount: 0,
      smsSharedNumberCount: 0, smsSegmentCount: 0, smsReviewRequiredCount: 0, smsFailureReasons: [] };
    const db = requireFirestore?.();
    if (!db || !churchId || !teamId || !scheduleId || !memberId || !claimToken ||
        !["assignment_confirmation_follow_up", "upcoming_service_reminder"].includes(purpose) ||
        !action?.selectedChannels?.sms || !Array.isArray(slots) || !slots.length || slots.length > 400) {
      return { blocked: true, reason: "Durable scheduling SMS delivery is unavailable.", ...counts };
    }
    const smsRunContext = requestedSmsRunContext || createAutomaticScheduleSmsRunContext();
    const smsBudget = smsRunContext.smsBudget || createScheduleSmsRunBudget({
      maxRecipients: maxAutomaticSmsRecipientsPerRun, maxSegments: maxAutomaticSmsRecipientsPerRun * 3,
    });
    const intentId = hashValue(`${churchId}|scheduling-assignment-sms|${action.actionId}|${purpose}`);
    let existing = await getDoc(COLLECTIONS.notificationIntents, intentId);
    if (existing && (existing.churchId !== churchId || existing.teamId !== teamId ||
        existing.sourceType !== "team_schedule" || existing.sourceId !== scheduleId ||
        existing.memberId !== memberId || existing.intentType !== expectedType || existing.channel !== "sms")) {
      return { reviewRequired: true, reason: "The scheduling SMS identity is occupied by unrelated delivery data.",
        ...counts, smsReviewRequiredCount: 1 };
    }
    const readAttempt = async (source, collection, id) => id ? getDoc(collection, id) : null;
    let priorAttempt = existing?.attemptId ? await readAttempt(existing, COLLECTIONS.smsDeliveryAttempts, existing.attemptId) : null;
    let acceptedAttempt = existing?.providerAcceptedAttemptId
      ? await readAttempt(existing, COLLECTIONS.smsDeliveryAttempts, existing.providerAcceptedAttemptId) : null;
    let priorState = scheduleInitialDeliveryState(existing, priorAttempt, acceptedAttempt, now());
    if (priorState === "accepted") return { completed: true, acceptedCount: 1,
      ...counts, smsAcceptedCount: 1, acceptedAssignmentCount: existing.assignmentCoverage?.length || slots.length };
    if (existing?.status === "sending") {
      const leaseExpiresAt = Date.parse(existing.sendLeaseExpiresAt || "");
      if (Number.isFinite(leaseExpiresAt) && leaseExpiresAt > now().getTime()) return {
        completed: false, workDeferred: true, retryAt: existing.sendLeaseExpiresAt,
        reason: "The scheduling SMS already has an active provider claim.", ...counts, smsPendingCount: 1,
        smsSegmentCount: Number(existing.automaticAuthorization?.segmentCount || 0) };
      if (priorState === "interrupted_before_provider") {
        const isStaleSendingAtNow = (item) => {
          const startedAt = Date.parse(item?.sendStartedAt || item?.approvedAt || priorAttempt?.createdAt || "");
          return Number.isFinite(startedAt) && now().getTime() - startedAt >= NOTIFICATION_SEND_STALE_AFTER_MS;
        };
        const recovered = await reconcileDelivery({ churchId, intentId, attemptId: existing.attemptId,
          expectedIntent: existing, recovery: true, isStaleSending: isStaleSendingAtNow,
          update: { status: "failed", outcome: "not_sent", failureCode: "dispatch_interrupted_before_provider" } });
        if (recovered.ignored) return { reviewRequired: true,
          reason: "The expired scheduling SMS claim could not be safely recovered.", ...counts, smsReviewRequiredCount: 1 };
        existing = recovered.intent || await getDoc(COLLECTIONS.notificationIntents, intentId);
        priorAttempt = existing?.attemptId ? await getDoc(COLLECTIONS.smsDeliveryAttempts, existing.attemptId) : null;
        acceptedAttempt = existing?.providerAcceptedAttemptId
          ? await getDoc(COLLECTIONS.smsDeliveryAttempts, existing.providerAcceptedAttemptId) : null;
        priorState = scheduleInitialDeliveryState(existing, priorAttempt, acceptedAttempt, now());
      } else {
        const isStaleSendingAtNow = (item) => {
          const startedAt = Date.parse(item?.sendStartedAt || item?.approvedAt || priorAttempt?.createdAt || "");
          return Number.isFinite(startedAt) && now().getTime() - startedAt >= NOTIFICATION_SEND_STALE_AFTER_MS;
        };
        const recovered = await reconcileDelivery({ churchId, intentId, attemptId: existing.attemptId,
          expectedIntent: existing, recovery: true, isStaleSending: isStaleSendingAtNow,
          update: { status: "pending", outcome: "unknown", failureCode: "dispatch_interrupted" } });
        return { reviewRequired: true, uncertainCount: recovered.ignored ? 0 : 1,
          reason: recovered.ignored ? "The expired scheduling SMS claim could not be reconciled safely."
            : "The SMS provider may have received this request. Review its outcome before another send.",
          ...counts, smsReviewRequiredCount: 1, smsUncertainCount: recovered.ignored ? 0 : 1 };
      }
    }
    if (["uncertain", "review_required", "failed"].includes(priorState)) return {
      reviewRequired: true, uncertainCount: priorState === "uncertain" ? 1 : 0,
      reason: existing?.reviewReason || existing?.lastError || "The SMS provider outcome needs review.",
      ...counts, smsReviewRequiredCount: 1, smsUncertainCount: priorState === "uncertain" ? 1 : 0 };
    if (priorState === "retryable_waiting") return { retryAt: existing.automaticRetryAt, workDeferred: true,
      ...counts, smsPendingCount: 1, smsSegmentCount: Number(existing.automaticAuthorization?.segmentCount || 0) };
    if (priorState === "handled") return { skipped: true, completed: true,
      reason: "This scheduling SMS intent is already suppressed.", ...counts };
    if (mode === "live" && (!automaticSmsDeliveryEnabled || !isScheduleBulkDispatchReady())) {
      return { blocked: true, retryableFailure: true, retryAt: new Date(now().getTime() + 30_000).toISOString(),
        reason: !automaticSmsDeliveryEnabled ? "The SCHEDULING_AUTOMATION_SMS_ENABLED server gate is off."
          : scheduleSmsDispatchConfig.readinessMessage || SCHEDULE_SMS_NOT_READY_ERROR, ...counts };
    }
    const syntheticIntent = { churchId, teamId, sourceType: "team_schedule", sourceId: scheduleId,
      memberId, intentType: "schedule_initial_notification", automaticAuthorization: { kind: "automatic_scheduling" } };
    const access = existing?.automaticAuthorization?.responseUrl
      ? { responseUrl: existing.automaticAuthorization.responseUrl }
      : await resolveScheduleNotificationContext(syntheticIntent, { preparePersonalAccess: true });
    const responseUrl = normalize(access?.responseUrl);
    if (!responseUrl) return { reviewRequired: true, reason: "A secure Volunteer Portal link could not be prepared.",
      ...counts, smsReviewRequiredCount: 1 };
    const selectedSlots = slots.map((slot) => ({
      occurrenceId: normalize(slot.occurrenceId), logicalOccurrenceId: normalize(slot.logicalOccurrenceId),
      cellKey: normalize(slot.cellKey), positionId: normalize(slot.positionId), response: normalize(slot.response),
      ...(slot.assignmentGeneration ? { assignmentGeneration: String(slot.assignmentGeneration),
        assignmentCreatedAt: String(slot.assignmentCreatedAt || "") } : {}),
    })).sort((a, b) => a.occurrenceId.localeCompare(b.occurrenceId) || a.cellKey.localeCompare(b.cellKey));
    if (selectedSlots.some((slot) => !slot.occurrenceId || !slot.logicalOccurrenceId || !slot.cellKey || !slot.positionId ||
        !["pending", "accepted"].includes(slot.response)) ||
        (purpose === "assignment_confirmation_follow_up" && selectedSlots.some((slot) => slot.response !== "pending"))) {
      return { reviewRequired: true, reason: "The current assignment response set is not eligible for this SMS.",
        ...counts, smsReviewRequiredCount: 1 };
    }
    const coverageEvent = purpose === "assignment_confirmation_follow_up"
      ? "schedule.assignment_confirmation_follow_up.sms" : "schedule.upcoming_service_reminder.sms";
    const coverageRows = scheduleAssignmentCoverageRows({ churchId, scheduleId, memberId,
      recipientEmail: memberId, coverageRecipient: memberId, slots: selectedSlots, hashValue,
      collections: { notificationDeliveries: COLLECTIONS.notificationDeliveries }, db, event: coverageEvent });
    const assignmentCoverage = coverageRows.map((row, index) => ({ id: row.id, deliveryKey: row.deliveryKey,
      occurrenceId: selectedSlots[index].occurrenceId, logicalOccurrenceId: selectedSlots[index].logicalOccurrenceId,
      cellKey: selectedSlots[index].cellKey, positionId: selectedSlots[index].positionId,
      response: selectedSlots[index].response,
      ...(selectedSlots[index].assignmentGeneration ? { assignmentGeneration: selectedSlots[index].assignmentGeneration,
        assignmentCreatedAt: selectedSlots[index].assignmentCreatedAt } : {}),
    }));
    const plainBody = String(messageBody || "").replace(/[^\x20-\x7E]/g, " ").replace(/\s+/g, " ").trim();
    const message = `${plainBody} Review your schedule: ${responseUrl}. Reply STOP to opt out.`;
    const measured = measureSmsMessage(message);
    if (!plainBody || measured.segmentCount > 3) return { reviewRequired: true,
      reason: "The scheduling SMS exceeds the safe three-segment limit.", ...counts, smsReviewRequiredCount: 1 };
    const activationBoundaryAt = String((await getDoc(COLLECTIONS.teamSchedulingAutomationSettings,
      schedulingSettingsIdFor({ churchId })))?.automaticSmsDeliveryActivatedAt || "");
    const defaults = await getDoc(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId }));
    const override = await getDoc(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId, teamId }));
    const authorizationRevision = Number(defaults?.automaticSmsDeliveryAuthorizationRevision || 0);
    const channelSettingsRevision = purpose === "assignment_confirmation_follow_up"
      ? Number(defaults?.assignmentConfirmationFollowUpNotificationChannelRevision || 0)
      : Number(defaults?.upcomingServiceReminderNotificationChannelRevision || 0);
    const teamChannelSettingsRevision = purpose === "assignment_confirmation_follow_up"
      ? Number(override?.assignmentConfirmationFollowUpNotificationChannelRevision || 0)
      : Number(override?.upcomingServiceReminderNotificationChannelRevision || 0);
    const preflightMember = await getDoc(COLLECTIONS.teamRosterMembers, memberId);
    const preflightPhone = resolveSmsMemberEligibility({ member: preflightMember, churchId, consent: null }).phoneNumber;
    const authorization = {
      kind: "automatic_scheduling", purpose, actionId: action.actionId, teamId, memberId,
      authorizedBy: String(defaults?.automaticSmsDeliveryAuthorizedBy || ""),
      authorizedAt: String(defaults?.automaticSmsDeliveryAuthorizedAt || activationBoundaryAt),
      activationBoundaryAt, authorizationRevision, channelSettingsRevision, teamChannelSettingsRevision,
      churchSettingsRevision: Number(defaults?.revision || 0), teamSettingsRevision: Number(override?.revision || 0),
      destinationFingerprint: destinationFingerprintFor(preflightPhone), responseUrl, deliveryDeadlineAt: action.deliveryDeadlineAt || "",
      assignmentCoverage, coverageEvent, message, segmentCount: measured.segmentCount,
      settingsRevision: { church: Number(defaults?.revision || 0), team: Number(override?.revision || 0),
        channel: channelSettingsRevision, teamChannel: teamChannelSettingsRevision,
        smsAuthorization: authorizationRevision },
    };
    const draft = existing ? { ...existing } : createNotificationIntent({ churchId,
      intentType: expectedType, sourceType: "team_schedule", sourceId: scheduleId,
      memberId, idempotencyKey: hashValue(`${action.actionId}|${purpose}|${memberId}|sms`),
      message, now: now().toISOString() });
    Object.assign(draft, { intentId, churchId, teamId, scheduleId, sourceType: "team_schedule", sourceId: scheduleId,
      intentType: expectedType, channel: "sms", memberId, recipientId: memberId, recipientType: "roster_member",
      message, status: "ready", outcome: "", approvalSnapshot: null, automaticAuthorization: authorization,
      assignmentCoverage, operationId: action.actionId, coverageEvent, updatedAt: now().toISOString() });
    draft.createdAt ||= now().toISOString();
    const validated = await validateIntent(draft, { responseUrlOverride: responseUrl, requireMessagingReady: false });
    if (validated.message !== message) return { reviewRequired: true,
      reason: "The current scheduling SMS payload changed during validation.", ...counts, smsReviewRequiredCount: 1 };
    authorization.destinationFingerprint = destinationFingerprintFor(validated.phoneNumber);
    authorization.payloadFingerprint = automaticAssignmentSmsPayloadFingerprintFor({ churchId, teamId, scheduleId,
      memberId, purpose, message: validated.message, destinationFingerprint: authorization.destinationFingerprint,
      assignmentCoverage, responseUrl, sourceFingerprint: validated.sourceFingerprint });
    authorization.sourceFingerprint = validated.sourceFingerprint;
    const persisted = await db.runTransaction(async (transaction) => {
      const ref = db.collection(COLLECTIONS.notificationIntents).doc(intentId);
      const [actionSnapshot, currentSnapshot] = await Promise.all([
        transaction.get(db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId)), transaction.get(ref),
      ]);
      if (!actionSnapshot.exists || actionSnapshot.data().state !== "claimed" || actionSnapshot.data().claimToken !== claimToken) return "stale";
      const current = currentSnapshot.exists ? currentSnapshot.data() : null;
      if (current && (current.churchId !== churchId || current.memberId !== memberId || current.intentType !== expectedType ||
          (current.providerDispatchClaimedAt && current.automaticAuthorization?.payloadFingerprint !== authorization.payloadFingerprint))) return "conflict";
      const currentAttemptSnapshot = current?.attemptId
        ? await transaction.get(db.collection(COLLECTIONS.smsDeliveryAttempts).doc(current.attemptId)) : null;
      const acceptedAttemptSnapshot = current?.providerAcceptedAttemptId
        ? await transaction.get(db.collection(COLLECTIONS.smsDeliveryAttempts).doc(current.providerAcceptedAttemptId)) : null;
      const currentAttempt = currentAttemptSnapshot?.exists ? currentAttemptSnapshot.data() : null;
      const acceptedAttempt = acceptedAttemptSnapshot?.exists ? acceptedAttemptSnapshot.data() : null;
      const currentState = scheduleInitialDeliveryState(current, currentAttempt, acceptedAttempt, now());
      if (currentState === "accepted") return { state: "already_accepted" };
      if (current?.status === "sending") {
        const leaseExpiresAt = Date.parse(current.sendLeaseExpiresAt || "");
        if (Number.isFinite(leaseExpiresAt) && leaseExpiresAt > now().getTime()) {
          return { state: "in_progress", retryAt: current.sendLeaseExpiresAt };
        }
        return { state: currentState === "interrupted_before_provider" ? "recovery_required" : "review_required" };
      }
      if (currentState === "retryable_waiting") return { state: "retryable_waiting", retryAt: current.automaticRetryAt };
      if (["uncertain", "review_required", "failed"].includes(currentState)) return {
        state: "review_required", uncertain: currentState === "uncertain" };
      if (currentState === "handled") return { state: "handled" };
      if (!["first_send", "retryable"].includes(currentState)) return { state: "review_required" };
      const checked = await readAutomaticAssignmentSmsAuthorization({ churchId, teamId, scheduleId,
        actionId: action.actionId, claimToken, authorization, now, requireServerGate: mode === "live",
        transaction, read: async (collection, id) => {
          const snapshot = await transaction.get(db.collection(collection).doc(id));
          return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
        } });
      if (!checked.eligible || JSON.stringify(checked.coverage) !== JSON.stringify(assignmentCoverage)) {
        if (checked.reasonCode === "configuration_unavailable") return { state: "unavailable" };
        if (checked.waitingForSpacing) return { state: "spacing_deferred", retryAt: checked.retryAt, reason: checked.reason };
        if (["expired", "spacing_suppressed"].includes(checked.reasonCode)) return { state: "skipped", reason: checked.reason };
        return { state: "obsolete" };
      }
      const next = { ...draft, automaticAuthorization: authorization,
        automaticRetryCount: Number(current?.automaticRetryCount || 0),
        automaticRetryWindowStartedAt: current?.automaticRetryWindowStartedAt || "",
        attemptId: current?.attemptId || "", createdAt: current?.createdAt || draft.createdAt,
        updatedAt: now().toISOString() };
      transaction.set(ref, next, { merge: false });
      const actionField = purpose === "assignment_confirmation_follow_up"
        ? "smsFollowUpIntentId" : "smsReminderIntentId";
      transaction.set(db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId), {
        [actionField]: intentId, updatedAt: now().toISOString(),
      }, { merge: true });
      return { state: "queued" };
    });
    if (persisted === "stale") return { blocked: true, reason: "The scheduling SMS action claim changed.", ...counts };
    if (persisted === "conflict") return { reviewRequired: true,
      reason: "The prior scheduling SMS payload changed after a provider attempt.", ...counts, smsReviewRequiredCount: 1 };
    if (persisted?.state === "already_accepted") return { completed: true, acceptedCount: 1,
      ...counts, smsAcceptedCount: 1, acceptedAssignmentCount: existing?.assignmentCoverage?.length || slots.length };
    if (persisted?.state === "in_progress") return { completed: false, workDeferred: true, retryAt: persisted.retryAt,
      reason: "The scheduling SMS already has an active provider claim.", ...counts, smsPendingCount: 1 };
    if (persisted?.state === "recovery_required") return { completed: false, workDeferred: true,
      retryAt: new Date(now().getTime() + 30_000).toISOString(),
      reason: "The expired provider claim was safely fenced for recovery; retry after its durable marker is reconciled.",
      ...counts, smsPendingCount: 1 };
    if (persisted?.state === "retryable_waiting") return { completed: false, workDeferred: true,
      retryAt: persisted.retryAt || new Date(now().getTime() + 30_000).toISOString(),
      reason: "The provider retry window has not opened yet.", ...counts, smsPendingCount: 1 };
    if (persisted?.state === "review_required") return { reviewRequired: true,
      uncertainCount: persisted.uncertain ? 1 : 0,
      reason: "The prior SMS provider attempt needs review before another dispatch.", ...counts,
      smsReviewRequiredCount: 1, smsUncertainCount: persisted.uncertain ? 1 : 0 };
    if (persisted?.state === "handled") return { skipped: true, completed: true,
      reason: "This scheduling SMS intent is already suppressed.", ...counts };
    if (persisted?.state === "unavailable") return { blocked: true, retryableFailure: true,
      retryAt: new Date(now().getTime() + 30_000).toISOString(),
      reason: scheduleSmsDispatchConfig.readinessMessage || "Automatic SMS is not ready on this server.", ...counts };
    if (persisted?.state === "spacing_deferred") return { completed: false, blocked: true, workDeferred: true,
      retryAt: persisted.retryAt || new Date(now().getTime() + 30_000).toISOString(),
      reason: persisted.reason || "A related assignment notification was accepted within the last 24 hours.",
      ...counts, smsPendingCount: 1 };
    if (persisted?.state === "skipped") return { skipped: true, reason: persisted.reason ||
      "The reminder is no longer inside its useful delivery window.", completed: true, ...counts };
    if (persisted?.state !== "queued") return { skipped: true, reason: "The schedule or assignment SMS authorization changed.",
      completed: true, ...counts };
    counts.smsEligibleCount = 1;
    counts.smsPreparedCount = 1;
    counts.smsPendingCount = 1;
    counts.smsQueuedCount = 1;
    counts.smsSegmentCount = measured.segmentCount;
    if (mode !== "live") return { preparedOnly: true, workDeferred: true, completed: false,
      lifecycle: `${purpose}_sms_prepared`, assignmentCount: assignmentCoverage.length, ...counts };
    if (!smsBudget.reserve(measured.segmentCount)) return { retryAt: new Date(now().getTime() + 30_000).toISOString(),
      workDeferred: true, completed: false, reason: "The shared automatic SMS run budget is exhausted.",
      assignmentCount: assignmentCoverage.length, ...counts };
    const captured = { statusCode: 200, body: null,
      json(body) { this.body = body; return body; }, status(value) { this.statusCode = value; return this; } };
    await scheduleSmsProviderGovernor.run({ segmentCount: measured.segmentCount, operation: async () => {
      await sendIntentOperation({ churchId, intentId, confirmed: true, approvalVersion: authorization.payloadFingerprint,
        backgroundContext: { kind: "automatic_scheduling", actionId: action.actionId, purpose,
          payloadFingerprint: authorization.payloadFingerprint, claimToken, now }, res: captured });
    } });
    if (captured.body?.success === true) return { completed: true, acceptedCount: 1,
      ...counts, acceptedAssignmentCount: assignmentCoverage.length, assignmentCount: assignmentCoverage.length,
      smsAcceptedCount: 1, smsAcceptedSegmentCount: measured.segmentCount, smsPendingCount: 0,
      smsQueuedCount: 0, smsSegmentCount: 0 };
    if (captured.body?.workDeferred) return { completed: false, blocked: true, workDeferred: true,
      retryAt: captured.body.retryAt || new Date(now().getTime() + 30_000).toISOString(),
      reason: captured.body.errorMessage || "A related assignment message is still within the spacing window.",
      ...counts, smsPendingCount: 1, smsQueuedCount: 0, smsSegmentCount: 0 };
    if (captured.body?.skipped) return { completed: true, skipped: true,
      reason: captured.body.errorMessage || "The reminder is no longer inside its useful delivery window.",
      ...counts, smsPendingCount: 0, smsQueuedCount: 0, smsSegmentCount: 0 };
    if (captured.body?.outcome === "unknown" || captured.statusCode === 202) return {
      reviewRequired: true, uncertainCount: 1, reason: captured.body?.errorMessage || "The SMS outcome is uncertain; automatic replay is held.",
      ...counts, smsUncertainCount: 1, smsUncertainSegmentCount: measured.segmentCount, smsPendingCount: 0,
      smsQueuedCount: 0, smsSegmentCount: 0 };
    if (captured.body?.retryableFailure) return { retryAt: captured.body.retryAt || new Date(now().getTime() + 30_000).toISOString(),
      retryableFailure: true, failedCount: 1, ...counts, smsFailedCount: 1, smsRetryableFailureCount: 1,
      reason: captured.body.errorMessage || "The SMS provider rejected the request and scheduled a bounded retry.",
      assignmentCount: assignmentCoverage.length };
    return { reviewRequired: true, failedCount: 1,
      reason: captured.body?.errorMessage || "The scheduling SMS needs review before another attempt.", ...counts, smsReviewRequiredCount: 1 };
  };

  return {
    listIntents,
    listMessageHistory,
    getIntentPreview,
    sendIntent,
    sendTeamIntakeIntent,
    prepareTeamIntakeIntent,
    prepareScheduleChangeSmsOperation,
    prepareReplacementInvitation,
    resolveReplacementInvitation,
    prepareAvailabilityBatch,
    prepareCustomBatch,
    getScheduleInitialSmsRecipients,
    prepareScheduleInitialSmsBatch,
    getAvailabilityBatch,
    abandonAvailabilityBatch,
    dispatchAvailabilityBatch,
    startScheduleBatchDispatcher,
    stopScheduleBatchDispatcher,
    saveEventIntents,
    dispatchAutomatically,
    dispatchAvailabilityAutomatically,
    dispatchSchedulingAssignmentSms,
    reconcileAcceptedSmsDelivery: saveAcceptedInitialScheduleSms,
    createAutomaticScheduleSmsRunContext,
    scheduleSmsProviderGovernor,
    automaticSendsDisabled: automaticSendsDisabled === true,
  };
};
