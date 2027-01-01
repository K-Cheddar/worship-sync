import { createHash, randomUUID } from "node:crypto";
import { FieldPath } from "firebase-admin/firestore";
import { calendarDateInTimeZone, resolveOccurrenceIdentity } from "../shared/teamScheduleOccurrences.ts";
import { canAuthorizeHistoricalEmail, evaluateAvailabilityRequestTiming } from "../shared/schedulingAutomationPolicy.ts";
import {
  planSchedulingCycle,
  publishedScheduleNotificationChannelIncludes,
  resolveAvailabilityNotificationChannel,
  resolveEffectiveSchedulingSettings,
  schedulingActionIdFor,
  schedulingCycleIdFor,
  schedulingSettingsIdFor,
} from "./schedulingCycles.js";
import { recoverExpiredSchedulingEmailLease } from "./schedulingEmailIntentLifecycle.js";
import { addChurchCalendarDays, resolveUpcomingServiceReminderAuthorization,
  upcomingServiceReminderDeliveryDeadlineAt, upcomingServiceReminderDueAt } from "./schedulingUpcomingServiceReminderPolicy.js";
import { createScheduleSmsRunBudget } from "./scheduleSmsDispatchBudget.js";

export const SCHEDULING_PROCESSOR_LIMITS = Object.freeze({
  churches: 100,
  teamsPerChurch: 50,
  maxTeamScopesPerRun: 250,
  cyclesPerRun: 250,
  actionsPerRun: 100,
  manualScheduleEmailsPerRun: 12,
  claimLeaseMs: 5 * 60 * 1000,
  maxAttempts: 5,
  budgetMs: 8 * 60 * 1000,
  lookAheadMonths: 4,
});

export const SCHEDULING_REQUEST_ON_TIME_GRACE_HOURS = 24;
export const SCHEDULING_CATCH_UP_MINIMUM_LOCAL_DAYS = 7;

const dateParts = (value) => {
  const [year, month, day] = String(value || "").split("-").map(Number);
  return year && month && day ? { year, month, day } : null;
};

const periodForOffset = (localDate, offset) => {
  const parts = dateParts(localDate);
  if (!parts) return "";
  const date = new Date(Date.UTC(parts.year, parts.month - 1 + offset, 1));
  return `${String(date.getUTCFullYear()).padStart(4, "0")}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
};

const stableUnique = (values) => [...new Set(values.filter(Boolean))];

const reminderTimingChangedBeforeDue = ({ saved, defaults, override, dueAt }) => {
  const dueMs = Date.parse(dueAt || "");
  if (!Number.isFinite(dueMs)) return false;
  const changedBeforeDue = (currentValue, savedValue) => {
    const currentMs = Date.parse(currentValue || "");
    const savedMs = Date.parse(savedValue || "");
    return Number.isFinite(currentMs) && Number.isFinite(savedMs) && currentMs <= dueMs && currentMs > savedMs;
  };
  return changedBeforeDue(defaults?.upcomingServiceReminderTimingUpdatedAt || defaults?.updatedAt || defaults?.createdAt,
    saved?.settingsTimingUpdatedAt) ||
    changedBeforeDue(override?.upcomingServiceReminderTimingUpdatedAt || override?.updatedAt || override?.createdAt,
      saved?.teamSettingsTimingUpdatedAt);
};

const timingForAction = ({ action, cycle, activationAt, now }) => evaluateAvailabilityRequestTiming({
  dueAt: action.dueAt,
  responseExpiresAt: cycle?.deadlines?.availabilityResponse?.dueAt,
  responseDeadlineLocalDate: cycle?.deadlines?.availabilityResponse?.localDate,
  serviceTimeZone: action.serviceTimeZone || cycle?.serviceTimeZone || "UTC",
  activationAt,
  now,
  graceHours: SCHEDULING_REQUEST_ON_TIME_GRACE_HOURS,
  catchUpCalendarDays: SCHEDULING_CATCH_UP_MINIMUM_LOCAL_DAYS,
});

const defaultLogger = {
  info: (event) => console.log(JSON.stringify(event)),
  error: (event) => console.error(JSON.stringify(event)),
};

const smsDeliveryResultFields = (delivery) => ({
  smsRecipientCount: Number(delivery?.smsRecipientCount || 0),
  smsEligibleCount: Number(delivery?.smsEligibleCount || 0),
  smsPreparedCount: Number(delivery?.smsPreparedCount || 0),
  smsPendingCount: Number(delivery?.smsPendingCount ?? delivery?.smsQueuedCount ?? 0),
  smsQueuedCount: Number(delivery?.smsQueuedCount || 0),
  smsAcceptedCount: Number(delivery?.smsAcceptedCount || 0),
  smsAcceptedSegmentCount: Number(delivery?.smsAcceptedSegmentCount || 0),
  smsDeliveredCount: Number(delivery?.smsDeliveredCount || 0),
  smsFailedCount: Number(delivery?.smsFailedCount || 0),
  smsRetryableFailureCount: Number(delivery?.smsRetryableFailureCount || 0),
  smsUncertainCount: Number(delivery?.smsUncertainCount || 0),
  smsUncertainSegmentCount: Number(delivery?.smsUncertainSegmentCount || 0),
  smsExcludedCount: Number(delivery?.smsExcludedCount || 0),
  smsMissingConsentCount: Number(delivery?.smsMissingConsentCount || 0),
  smsOptedOutCount: Number(delivery?.smsOptedOutCount || 0),
  smsNoMobileCount: Number(delivery?.smsNoMobileCount || 0),
  smsSharedNumberCount: Number(delivery?.smsSharedNumberCount || 0),
  smsSegmentCount: Number(delivery?.smsSegmentCount || 0),
  smsReviewRequiredCount: Number(delivery?.smsReviewRequiredCount || 0),
  smsFailureReasons: Array.isArray(delivery?.smsFailureReasons)
    ? delivery.smsFailureReasons.slice(0, 5).map((reason) => String(reason || "").slice(0, 240)) : [],
});

/** Firestore backed, short-lived scheduling processor. It has no provider API. */
export const createSchedulingAutomationProcessor = ({
  firestore,
  collections,
  createAvailabilityRequest,
  deliverAvailabilityEmails = async () => ({ blocked: true, reason: "Email delivery is unavailable." }),
  deliverAvailabilitySms = async () => ({ blocked: true, reason: "SMS delivery is unavailable." }),
  deliverDraftReadyNotification = async () => ({ blocked: true, reason: "Draft notification delivery is unavailable." }),
  deliverPublishedScheduleNotification = async () => ({ blocked: true, reason: "Published schedule notification delivery is unavailable." }),
  deliverManualScheduleEmailOperation = async () => ({ blocked: true, reason: "Manual schedule email delivery is unavailable." }),
  deliverAssignmentConfirmationFollowUp = async () => ({ blocked: true, reason: "Assignment confirmation follow-up delivery is unavailable." }),
  deliverUpcomingServiceReminder = async () => ({ blocked: true, reason: "Upcoming service reminder delivery is unavailable." }),
  createSmsRunContext = () => ({
    smsBudget: createScheduleSmsRunBudget({ maxRecipients: 10, maxSegments: 30 }),
    audienceReadCache: new Map(),
  }),
  previewAvailabilityEmails = async () => ({ eligible: false, reason: "Email delivery preview is unavailable." }),
  prepareScheduleDraft = async ({ dryRun } = {}) => {
    if (dryRun) return { eligible: false, reason: "Automatic draft preparation preview is unavailable." };
    throw new Error("Automatic draft preparation is unavailable.");
  },
  automaticEmailDeliveryEnabled = false,
  emailDeliveryConfigured = false,
  now = () => new Date(),
  logger = defaultLogger,
  limits = SCHEDULING_PROCESSOR_LIMITS,
  processorStateNamespace = "global",
}) => {
  if (!firestore?.collection || typeof createAvailabilityRequest !== "function") {
    throw new TypeError("Firestore and the shared availability-request operation are required.");
  }

  const getData = async (collection, id) => {
    const snapshot = await firestore.collection(collection).doc(id).get();
    return snapshot.exists ? { id: snapshot.id, ...snapshot.data() } : null;
  };

  const settingsId = (churchId, teamId = "defaults") => schedulingSettingsIdFor({ churchId, teamId });
  const cycleId = (churchId, teamId, periodId) => schedulingCycleIdFor({ churchId, teamId, periodId });
  const processorStateCollection = collections.teamSchedulingProcessorState || "teamSchedulingProcessorState";
  const teamCursorId = (churchId) => `${processorStateNamespace}-team-page-${createHash("sha256").update(churchId).digest("hex")}`;
  const readCursor = async (id) => {
    const state = await getData(processorStateCollection, id);
    return { value: String(state?.cursor || ""), revision: Number(state?.revision || 0) };
  };
  const saveCursor = async ({ id, expectedRevision, value, shouldPersist }) => {
    if (!shouldPersist || !value) return false;
    const ref = firestore.collection(processorStateCollection).doc(id);
    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const currentRevision = Number(snapshot.exists ? snapshot.data().revision || 0 : 0);
      if (currentRevision !== expectedRevision) return false;
      transaction.set(ref, { namespace: processorStateNamespace, cursor: value, revision: currentRevision + 1, updatedAt: now().toISOString() }, { merge: false });
      return true;
    });
  };
  const readPage = async ({ query, cursor, limit }) => {
    const first = await (cursor ? query.startAfter(cursor).limit(limit).get() : query.limit(limit).get());
    if (first.size > 0 || !cursor) return first.docs;
    return (await query.limit(limit).get()).docs;
  };

  const automaticDraftPreparationEnabled = (defaults, override) =>
    defaults?.automaticDraftPreparationEnabled === true &&
    (override?.automaticDraftPreparationMode || "inherit") !== "disabled";

  const availabilityChannels = (defaults, override, purpose) => {
    const channel = resolveAvailabilityNotificationChannel({ defaults, override, purpose });
    return { channel,
      email: publishedScheduleNotificationChannelIncludes(channel, "email"),
      sms: publishedScheduleNotificationChannelIncludes(channel, "sms") };
  };

  const preparationNeedsAuthorization = ({ action, cycle, activationAt, localDate }) =>
    !Number.isFinite(Date.parse(activationAt || "")) ||
    Date.parse(action.dueAt || "") < Date.parse(activationAt || "") ||
    String(cycle?.periodStart || "") <= String(localDate || "");

const hasPreparationAuthorization = (action, activationAt) =>
  action?.preparationAuthorization?.kind === "manual" &&
  action.preparationAuthorization.activationBoundaryAt === activationAt &&
  Boolean(String(action.preparationAuthorization.authorizedBy || "").trim()) &&
  Number.isFinite(Date.parse(action.preparationAuthorization.authorizedAt || ""));

  const ensureCycle = async ({ churchId, team, church, defaults, override, periodId, activationAt, mode }) => {
    const effective = resolveEffectiveSchedulingSettings({ defaults, override });
    if (!effective.enabled) return { status: "disabled", cycle: null, actions: [] };
    const planned = planSchedulingCycle({
      churchId,
      teamId: team.teamId || team.id,
      periodId,
      serviceTimeZone: church.serviceTimeZone,
      effective,
      createdAt: now().toISOString(),
      createdBy: null,
    });
    const cycleRef = firestore.collection(collections.teamSchedulingCycles).doc(planned.cycle.cycleId);
    const actionRefs = planned.actions.map((action) => firestore.collection(collections.teamSchedulingActions).doc(action.actionId));
    return firestore.runTransaction(async (transaction) => {
      const existingCycle = await transaction.get(cycleRef);
      if (!existingCycle.exists) {
        const currentDefaultsRef = firestore.collection(collections.teamSchedulingAutomationSettings).doc(settingsId(churchId));
        const currentOverrideRef = firestore.collection(collections.teamSchedulingAutomationSettings).doc(settingsId(churchId, team.teamId || team.id));
        const [defaultsSnapshot, overrideSnapshot] = await Promise.all([
          transaction.get(currentDefaultsRef),
          transaction.get(currentOverrideRef),
        ]);
        const latestDefaults = defaultsSnapshot.exists ? defaultsSnapshot.data() : defaults;
        const latestOverride = overrideSnapshot.exists ? overrideSnapshot.data() : override;
        const latestEffective = resolveEffectiveSchedulingSettings({ defaults: latestDefaults, override: latestOverride });
        if (!latestDefaults.availabilityAutomationEnabled ||
            latestDefaults.availabilityAutomationActivatedAt !== activationAt || !latestEffective.enabled) {
          return { status: "disabled", cycle: null, actions: [] };
        }
        const fresh = planSchedulingCycle({
          churchId,
          teamId: team.teamId || team.id,
          periodId,
          serviceTimeZone: church.serviceTimeZone,
          effective: latestEffective,
          createdAt: now().toISOString(),
          createdBy: null,
        });
        const responseDeadline = fresh.cycle.deadlines.availabilityResponse;
        const runnableTypes = new Set(["availability_request", "availability_follow_up", "leader_summary"]);
        const prepareEnabled = automaticDraftPreparationEnabled(latestDefaults, latestOverride);
        const preparationBoundary = latestDefaults.automaticDraftPreparationActivatedAt || null;
        fresh.cycle.automationEnabled = true;
        fresh.cycle.availabilityFormCreationEnabled = latestDefaults.availabilityFormCreationEnabled === true;
        fresh.cycle.automaticDraftPreparationEnabled = prepareEnabled;
        fresh.cycle.automaticDraftPreparationActivationBoundaryAt = preparationBoundary;
        fresh.cycle.activationBoundaryAt = activationAt;
        fresh.cycle.createdByAutomation = true;
        fresh.actions = fresh.actions.map((action) => {
          if (action.actionType === "prepare_schedule_draft") {
            const localToday = calendarDateInTimeZone(now(), church.serviceTimeZone || "UTC");
            if (!prepareEnabled) return { ...action, state: "planned", enabled: false,
              lastError: "Automatic draft preparation is disabled for this church or team." };
            if (preparationNeedsAuthorization({ action, cycle: fresh.cycle, activationAt: preparationBoundary, localDate: localToday })) {
              return { ...action, state: "review_required", enabled: false,
                requiresPreparationAuthorization: true,
                lastError: "This cycle predates automatic draft preparation activation or its period has started; explicit leader authorization is required." };
            }
            return { ...action, state: "pending", enabled: true, lastError: null };
          }
          if (!runnableTypes.has(action.actionType)) return action;
          const emailActivatedAt = Date.parse(latestDefaults.availabilityEmailDeliveryActivatedAt || "");
          const smsActivatedAt = Date.parse(latestDefaults.automaticSmsDeliveryActivatedAt || "");
          const purpose = action.actionType === "availability_follow_up" ? "availability_follow_up" : "availability_request";
          const channels = availabilityChannels(latestDefaults, latestOverride, purpose);
          const leaderEmailAction = action.actionType === "leader_summary";
          const emailAction = leaderEmailAction || (action.actionType === "availability_follow_up" && channels.email);
          const emailEligible = emailAction && latestDefaults.availabilityEmailDeliveryEnabled === true &&
            Number.isFinite(emailActivatedAt) && Date.parse(action.dueAt || "") >= emailActivatedAt;
          const smsEligible = action.actionType === "availability_follow_up" && channels.sms &&
            latestDefaults.automaticSmsDeliveryEnabled === true && Boolean(latestDefaults.automaticSmsDeliveryAuthorizedBy) &&
            Number.isFinite(smsActivatedAt) && Date.parse(action.dueAt || "") >= smsActivatedAt;
          const timing = action.actionType === "availability_request"
            ? timingForAction({ action, cycle: fresh.cycle, activationAt, now: now() })
            : action.actionType === "leader_summary"
              ? { eligible: emailEligible,
                reason: "This action predates email activation and needs explicit administrator catch-up authorization." }
              : { eligible: emailEligible || smsEligible,
                reason: channels.sms && !smsEligible
                  ? "Automatic SMS is not authorized for this action date; historical SMS catch-up is withheld."
                  : "No selected availability channel is currently authorized for this action." };
          const formCreationPaused = action.actionType === "availability_request" &&
            latestDefaults.availabilityFormCreationEnabled !== true;
          const emailPaused = emailAction && !emailEligible;
          const needsCatchUp = emailAction && latestDefaults.availabilityEmailDeliveryEnabled === true && Number.isFinite(emailActivatedAt) &&
            Date.parse(action.dueAt || "") < emailActivatedAt && !smsEligible;
          const noChannel = action.actionType === "availability_follow_up" && !channels.email && !channels.sms;
          const state = formCreationPaused || emailPaused && leaderEmailAction || noChannel ? "pending" :
            timing.eligible ? "pending" : needsCatchUp ? "review_required" : "pending";
          const reason = timing.eligible ? null : timing.reason;
          const deliveryAuthorization = emailAction && emailEligible ? {
            kind: "automatic",
            authorizedAt: now().toISOString(),
            activationBoundaryAt: latestDefaults.availabilityEmailDeliveryActivatedAt,
            authorizedBy: null,
          } : undefined;
          const enabled = state === "pending" && !formCreationPaused && !noChannel &&
            (action.actionType === "availability_request" || timing.eligible && (!leaderEmailAction || emailEligible));
          return { ...action, enabled, state,
            ...(deliveryAuthorization ? { deliveryAuthorization } : {}),
            ...(needsCatchUp ? { requiresCatchUpAuthorization: true } : {}),
            ...(formCreationPaused ? { lastError: "Automatic availability form creation is disabled." } : {}),
            ...(emailPaused && leaderEmailAction ? { lastError: "Automatic availability email is disabled." } : {}),
            ...(!formCreationPaused && !(emailPaused && leaderEmailAction) && reason ? { lastError: reason } : {}) };
        });
        transaction.create(cycleRef, fresh.cycle);
        fresh.actions.forEach((action) => transaction.create(
          firestore.collection(collections.teamSchedulingActions).doc(action.actionId), action,
        ));
        return { status: "created", cycle: fresh.cycle, actions: fresh.actions };
      }

      const cycle = { cycleId: existingCycle.id, ...existingCycle.data() };
      const currentDefaultsRef = firestore.collection(collections.teamSchedulingAutomationSettings).doc(settingsId(churchId));
      const currentOverrideRef = firestore.collection(collections.teamSchedulingAutomationSettings).doc(settingsId(churchId, team.teamId || team.id));
      const [currentDefaultsSnapshot, currentOverrideSnapshot] = await Promise.all([
        transaction.get(currentDefaultsRef),
        transaction.get(currentOverrideRef),
      ]);
      const currentDefaults = currentDefaultsSnapshot.exists ? currentDefaultsSnapshot.data() : defaults;
      const currentOverride = currentOverrideSnapshot.exists ? currentOverrideSnapshot.data() : override;
      const currentEffective = resolveEffectiveSchedulingSettings({ defaults: currentDefaults, override: currentOverride });
      if (!currentDefaults.availabilityAutomationEnabled ||
          currentDefaults.availabilityAutomationActivatedAt !== activationAt || !currentEffective.enabled) {
        return { status: "disabled", cycle, actions: [] };
      }
      const actionSnapshots = await Promise.all(actionRefs.map((ref) => transaction.get(ref)));
      const actions = actionSnapshots.filter((snapshot) => snapshot.exists)
        .map((snapshot) => ({ actionId: snapshot.id, ...snapshot.data() }));
      const missingEmailDelivery = actionSnapshots.find((snapshot, index) =>
        planned.actions[index]?.actionType === "availability_email_delivery" && !snapshot.exists,
      );
      if (missingEmailDelivery) {
        const plannedDelivery = planned.actions.find((action) => action.actionType === "availability_email_delivery");
        const requestAction = actions.find((action) => action.actionType === "availability_request");
        const hasCompletedRequest = requestAction?.state === "completed" && Boolean(requestAction.relatedFormId);
        const channels = availabilityChannels(currentDefaults, currentOverride, "availability_request");
        const emailBoundary = Date.parse(currentDefaults.availabilityEmailDeliveryActivatedAt || "");
        const smsBoundary = Date.parse(currentDefaults.automaticSmsDeliveryActivatedAt || "");
        const emailReady = channels.email && currentDefaults.availabilityEmailDeliveryEnabled === true &&
          Number.isFinite(emailBoundary) && Date.parse(plannedDelivery?.dueAt || "") >= emailBoundary;
        const smsReady = channels.sms && currentDefaults.automaticSmsDeliveryEnabled === true &&
          Boolean(currentDefaults.automaticSmsDeliveryAuthorizedBy) && Number.isFinite(smsBoundary) &&
          Date.parse(plannedDelivery?.dueAt || "") >= smsBoundary;
        const compatibleDelivery = {
          ...plannedDelivery,
          state: hasCompletedRequest ? "pending" : "planned",
          enabled: hasCompletedRequest && (emailReady || smsReady && mode !== "dry-run"),
          relatedFormId: hasCompletedRequest ? requestAction.relatedFormId : null,
          result: hasCompletedRequest ? { lifecycle: "awaiting_availability_delivery", compatibilityUpgrade: true } : null,
          createdAt: cycle.createdAt || now().toISOString(),
          updatedAt: now().toISOString(),
        };
        transaction.create(
          firestore.collection(collections.teamSchedulingActions).doc(compatibleDelivery.actionId),
          compatibleDelivery,
        );
        actions.push(compatibleDelivery);
        if (!(cycle.plannedActionIds || []).includes(compatibleDelivery.actionId)) {
          cycle.plannedActionIds = [...(cycle.plannedActionIds || []), compatibleDelivery.actionId];
          transaction.set(cycleRef, { plannedActionIds: cycle.plannedActionIds, updatedAt: now().toISOString() }, { merge: true });
        }
      }
      const missingDraftReadyNotification = actionSnapshots.find((snapshot, index) =>
        planned.actions[index]?.actionType === "draft_ready_notification" && !snapshot.exists,
      );
      if (missingDraftReadyNotification) {
        const plannedNotification = planned.actions.find((action) => action.actionType === "draft_ready_notification");
        const prepareAction = actions.find((action) => action.actionType === "prepare_schedule_draft");
        const scheduleId = prepareAction?.state === "completed"
          ? prepareAction.relatedScheduleId || prepareAction.result?.scheduleId : null;
        const compatibleNotification = {
          ...plannedNotification,
          state: scheduleId ? "pending" : "planned",
          enabled: false,
          relatedScheduleId: scheduleId || null,
          result: scheduleId ? { lifecycle: "awaiting_draft_preparation_notification", compatibilityUpgrade: true } : null,
          createdAt: cycle.createdAt || now().toISOString(),
          updatedAt: now().toISOString(),
        };
        transaction.create(
          firestore.collection(collections.teamSchedulingActions).doc(compatibleNotification.actionId),
          compatibleNotification,
        );
        actions.push(compatibleNotification);
        if (!(cycle.plannedActionIds || []).includes(compatibleNotification.actionId)) {
          cycle.plannedActionIds = [...(cycle.plannedActionIds || []), compatibleNotification.actionId];
          transaction.set(cycleRef, { plannedActionIds: cycle.plannedActionIds, updatedAt: now().toISOString() }, { merge: true });
        }
      }
      const activationEnabled = currentDefaults.availabilityAutomationEnabled && currentEffective.enabled;
      if (!activationEnabled) return { status: "disabled", cycle, actions };
      const prepareEnabled = automaticDraftPreparationEnabled(currentDefaults, currentOverride);
      const preparationBoundary = currentDefaults.automaticDraftPreparationActivatedAt || null;
      if (!cycle.automationEnabled || cycle.activationBoundaryAt !== activationAt ||
          cycle.availabilityFormCreationEnabled !== (currentDefaults.availabilityFormCreationEnabled === true) ||
          cycle.automaticDraftPreparationEnabled !== prepareEnabled ||
          cycle.automaticDraftPreparationActivationBoundaryAt !== preparationBoundary) {
        transaction.set(cycleRef, {
          automationEnabled: true,
          availabilityFormCreationEnabled: currentDefaults.availabilityFormCreationEnabled === true,
          automaticDraftPreparationEnabled: prepareEnabled,
          automaticDraftPreparationActivationBoundaryAt: preparationBoundary,
          activationBoundaryAt: activationAt,
          updatedAt: now().toISOString(),
        }, { merge: true });
      }
      const runnableTypes = new Set(["availability_request", "availability_follow_up", "leader_summary"]);
      const updatedActions = actions.map((action) => {
        if (action.actionType === "prepare_schedule_draft") {
          if (["completed", "skipped", "canceled", "permanent_failure"].includes(action.state)) return action;
          const localToday = calendarDateInTimeZone(now(), church.serviceTimeZone || "UTC");
          const needsAuthorization = prepareEnabled && preparationNeedsAuthorization({
            action, cycle, activationAt: preparationBoundary, localDate: localToday,
          }) && !hasPreparationAuthorization(action, preparationBoundary);
          const enabled = prepareEnabled && !needsAuthorization &&
            ["planned", "pending", "retryable_failure", "claimed"].includes(action.state);
          const disabledAfterAuthorizationHold = !prepareEnabled && action.requiresPreparationAuthorization === true;
          const state = needsAuthorization ? "review_required"
            : disabledAfterAuthorizationHold || action.state === "planned" ? "pending" : action.state;
          const lastError = !prepareEnabled
            ? disabledAfterAuthorizationHold || ["planned", "pending"].includes(action.state)
              ? "Automatic draft preparation is disabled for this church or team." : action.lastError
            : needsAuthorization
              ? "This cycle predates automatic draft preparation activation or its period has started; explicit leader authorization is required."
              : null;
          const patch = {
            ...(action.enabled !== enabled ? { enabled } : {}),
            ...(action.state !== state ? { state } : {}),
            ...(needsAuthorization ? { requiresPreparationAuthorization: true } : {}),
            ...(!needsAuthorization && action.requiresPreparationAuthorization ? { requiresPreparationAuthorization: false } : {}),
            ...(action.lastError !== lastError ? { lastError } : {}),
            ...((action.enabled !== enabled || action.state !== state || action.lastError !== lastError ||
              Boolean(action.requiresPreparationAuthorization) === !needsAuthorization) ? { updatedAt: now().toISOString() } : {}),
          };
          if (Object.keys(patch).length) transaction.set(
            firestore.collection(collections.teamSchedulingActions).doc(action.actionId), patch, { merge: true },
          );
          return { ...action, ...patch };
        }
        if (action.actionType === "draft_ready_notification") {
          if (action.state === "claimed" || action.result?.reviewRequired) return action;
          if (["completed", "skipped", "canceled", "permanent_failure"].includes(action.state)) return action;
          const prepareAction = actions.find((candidate) => candidate.actionType === "prepare_schedule_draft");
          const scheduleId = prepareAction?.state === "completed"
            ? prepareAction.relatedScheduleId || prepareAction.result?.scheduleId : action.relatedScheduleId;
          if (!scheduleId) return action;
          const emailBoundary = Date.parse(currentDefaults.availabilityEmailDeliveryActivatedAt || "");
          const dueAt = Date.parse(action.dueAt || "");
          const hasAuthorization = action.deliveryAuthorization?.activationBoundaryAt === currentDefaults.availabilityEmailDeliveryActivatedAt;
          const requiresCatchUp = currentDefaults.availabilityEmailDeliveryEnabled === true &&
            Number.isFinite(emailBoundary) && dueAt < emailBoundary && !hasAuthorization;
          const serverDeliveryReady = automaticEmailDeliveryEnabled && emailDeliveryConfigured;
          const authorizedForBoundary = currentDefaults.availabilityEmailDeliveryEnabled === true &&
            Number.isFinite(emailBoundary) && dueAt >= emailBoundary;
          const deliveryAuthorization = hasAuthorization ? action.deliveryAuthorization : authorizedForBoundary ? {
            kind: "automatic", authorizedAt: now().toISOString(),
            activationBoundaryAt: currentDefaults.availabilityEmailDeliveryActivatedAt, authorizedBy: null,
          } : null;
          const ready = currentDefaults.availabilityEmailDeliveryEnabled === true &&
            serverDeliveryReady && Boolean(deliveryAuthorization) && mode === "live";
          if (action.result?.sendingCount > 0) return action;
          const nextState = requiresCatchUp ? "review_required" : action.state === "planned" ? "pending" : action.state;
          const patch = {
            relatedScheduleId: scheduleId,
            state: nextState,
            enabled: action.state === "claimed" ? action.enabled
              : ready && !["completed", "skipped", "review_required"].includes(action.state),
            ...(deliveryAuthorization ? { deliveryAuthorization } : {}),
            ...(!deliveryAuthorization ? { deliveryAuthorization: null } : {}),
            ...(requiresCatchUp ? { requiresCatchUpAuthorization: true,
              lastError: "This draft notification predates email activation and needs explicit administrator catch-up authorization." }
              : { requiresCatchUpAuthorization: false,
                lastError: currentDefaults.availabilityEmailDeliveryEnabled !== true
                  ? "Automatic email delivery is disabled."
              : !serverDeliveryReady ? "Email delivery is unavailable on this server."
                : mode !== "live" ? "Email delivery remains disabled until a live run." : null }),
            ...(!action.result ? { result: { lifecycle: "awaiting_draft_preparation_notification" } } : {}),
            updatedAt: now().toISOString(),
          };
          transaction.set(firestore.collection(collections.teamSchedulingActions).doc(action.actionId), patch, { merge: true });
          return { ...action, ...patch };
        }
        if (action.actionType === "availability_email_delivery") {
          if (["completed", "skipped", "canceled", "permanent_failure"].includes(action.state)) return action;
          const eligibleState = ["planned", "pending", "retryable_failure", "claimed"].includes(action.state);
          const channels = availabilityChannels(currentDefaults, currentOverride, "availability_request");
          const emailBoundary = Date.parse(currentDefaults.availabilityEmailDeliveryActivatedAt || "");
          const smsBoundary = Date.parse(currentDefaults.automaticSmsDeliveryActivatedAt || "");
          const dueAt = Date.parse(action.dueAt || "");
          const emailEligible = channels.email && currentDefaults.availabilityEmailDeliveryEnabled === true &&
            Number.isFinite(emailBoundary) && dueAt >= emailBoundary;
          const smsEligible = channels.sms && currentDefaults.automaticSmsDeliveryEnabled === true &&
            Boolean(currentDefaults.automaticSmsDeliveryAuthorizedBy) && Number.isFinite(smsBoundary) && dueAt >= smsBoundary;
          const canAuthorizeAutomatically = emailEligible &&
            Number.isFinite(emailBoundary) && dueAt >= emailBoundary && eligibleState &&
            (action.enabled || ["No authorized availability delivery channel is selected.",
              "Email delivery remains disabled until an authorized live run."].includes(action.lastError)) &&
            !action.deliveryAuthorization;
          const deliveryAuthorization = canAuthorizeAutomatically ? {
            kind: "automatic",
            authorizedAt: now().toISOString(),
            activationBoundaryAt: currentDefaults.availabilityEmailDeliveryActivatedAt,
            authorizedBy: null,
          } : action.deliveryAuthorization;
          const needsCatchUp = channels.email && currentDefaults.availabilityEmailDeliveryEnabled === true &&
            canAuthorizeHistoricalEmail(action) && Boolean(action.relatedFormId) &&
            Number.isFinite(emailBoundary) && dueAt < emailBoundary &&
            !deliveryAuthorization && !smsEligible;
          const enabled = action.state === "claimed" ? action.enabled :
            eligibleState && Boolean(action.relatedFormId) && (emailEligible && Boolean(deliveryAuthorization) || smsEligible);
          const hasNewAuthorization = Boolean(deliveryAuthorization && !action.deliveryAuthorization);
          const clearCatchUpRequirement = Boolean(!needsCatchUp && action.requiresCatchUpAuthorization);
          const clearDeliveryGateError = Boolean(deliveryAuthorization && [
            "Email delivery remains disabled until an authorized live run.",
            "This open availability request predates email activation and needs explicit administrator catch-up authorization.",
          ].includes(action.lastError));
          const patch = {
            notificationChannels: { email: channels.email, sms: channels.sms },
            ...(enabled !== action.enabled ? { enabled } : {}),
            ...(hasNewAuthorization ? { deliveryAuthorization } : {}),
            ...(needsCatchUp ? { requiresCatchUpAuthorization: true,
              lastError: "This open availability request predates email activation and needs explicit administrator catch-up authorization." } : {}),
            ...(!needsCatchUp && clearCatchUpRequirement ? { requiresCatchUpAuthorization: false } : {}),
            ...(!needsCatchUp && clearDeliveryGateError ? { lastError: null } : {}),
            ...(needsCatchUp ? { state: "review_required" } :
              action.state === "review_required" && !action.result?.uncertainCount && smsEligible
                ? { state: "pending", result: { lifecycle: "availability_sms_ready_after_email_catch_up_hold" } } : {}),
            ...((enabled !== action.enabled || hasNewAuthorization || needsCatchUp || clearCatchUpRequirement || clearDeliveryGateError)
              ? { updatedAt: now().toISOString() } : {}),
          };
          if (action.state === "review_required" && smsEligible && !needsCatchUp) patch.enabled = true;
          if (Object.keys(patch).length) transaction.set(firestore.collection(collections.teamSchedulingActions).doc(action.actionId), patch, { merge: true });
          return { ...action, ...patch };
        }
        if (action.actionType === "availability_request" && ["pending", "retryable_failure"].includes(action.state)) {
          if (currentDefaults.availabilityFormCreationEnabled !== true) {
            if (action.enabled || action.lastError !== "Automatic availability form creation is disabled.") {
              transaction.set(firestore.collection(collections.teamSchedulingActions).doc(action.actionId), {
                enabled: false,
                lastError: "Automatic availability form creation is disabled.",
                updatedAt: now().toISOString(),
              }, { merge: true });
            }
            return { ...action, enabled: false, lastError: "Automatic availability form creation is disabled." };
          }
          const timing = timingForAction({ action, cycle, activationAt, now: now() });
          if (!timing.eligible) {
            transaction.set(firestore.collection(collections.teamSchedulingActions).doc(action.actionId), {
              state: "review_required",
              enabled: false,
              lastError: timing.reason,
              updatedAt: now().toISOString(),
            }, { merge: true });
            return { ...action, state: "review_required", enabled: false, lastError: timing.reason };
          }
          if (!action.enabled) {
            transaction.set(firestore.collection(collections.teamSchedulingActions).doc(action.actionId), {
              enabled: true,
              lastError: null,
              updatedAt: now().toISOString(),
            }, { merge: true });
            return { ...action, enabled: true, lastError: null };
          }
          return action;
        }
        if (action.actionType === "availability_follow_up") {
          if (["completed", "skipped", "canceled", "permanent_failure"].includes(action.state)) return action;
          const channels = availabilityChannels(currentDefaults, currentOverride, "availability_follow_up");
          const emailBoundary = Date.parse(currentDefaults.availabilityEmailDeliveryActivatedAt || "");
          const smsBoundary = Date.parse(currentDefaults.automaticSmsDeliveryActivatedAt || "");
          const dueAt = Date.parse(action.dueAt || "");
          const eligibleState = ["planned", "pending", "retryable_failure", "claimed"].includes(action.state);
          const emailEligible = channels.email && currentDefaults.availabilityEmailDeliveryEnabled === true &&
            Number.isFinite(emailBoundary) && dueAt >= emailBoundary;
          const smsEligible = channels.sms && currentDefaults.automaticSmsDeliveryEnabled === true &&
            Boolean(currentDefaults.automaticSmsDeliveryAuthorizedBy) && Number.isFinite(smsBoundary) && dueAt >= smsBoundary;
          const emailAuthorization = action.deliveryAuthorization || (emailEligible && eligibleState ? {
            kind: "automatic", authorizedAt: now().toISOString(),
            activationBoundaryAt: currentDefaults.availabilityEmailDeliveryActivatedAt, authorizedBy: null,
          } : null);
          const legacyCatchUp = channels.email && currentDefaults.availabilityEmailDeliveryEnabled === true &&
            Number.isFinite(emailBoundary) && dueAt < emailBoundary &&
            Boolean(action.relatedFormId || cycle.availabilityFormIds?.length) && !emailAuthorization && canAuthorizeHistoricalEmail(action);
          const hasSmsPath = smsEligible && Boolean(action.relatedFormId || cycle.availabilityFormIds?.length);
          const nextState = legacyCatchUp && !hasSmsPath ? "review_required"
            : action.state === "review_required" && hasSmsPath ? "pending"
              : action.state === "planned" ? "pending" : action.state;
          const enabled = action.state === "claimed" ? action.enabled
            : eligibleState && Boolean(action.relatedFormId || cycle.availabilityFormIds?.length) &&
              (emailEligible && Boolean(emailAuthorization) || smsEligible);
          const canRun = ["pending", "retryable_failure"].includes(nextState) && enabled;
          const patch = {
            notificationChannels: { email: channels.email, sms: channels.sms },
            ...(emailAuthorization ? { deliveryAuthorization: emailAuthorization } : {}),
            state: nextState,
            enabled: canRun,
            ...(legacyCatchUp && !hasSmsPath ? { requiresCatchUpAuthorization: true,
              lastError: "This action predates email activation and needs explicit administrator catch-up authorization." }
              : hasSmsPath ? { requiresCatchUpAuthorization: false, lastError: null }
                : channels.sms && !smsEligible ? { lastError: "Automatic SMS is not authorized for this action date; historical SMS catch-up is withheld." }
                  : {}),
            ...((action.state !== nextState || action.enabled !== canRun ||
              JSON.stringify(action.notificationChannels || {}) !== JSON.stringify({ email: channels.email, sms: channels.sms }) ||
              (emailAuthorization && JSON.stringify(action.deliveryAuthorization || {}) !== JSON.stringify(emailAuthorization)))
              ? { updatedAt: now().toISOString() } : {}),
          };
          transaction.set(firestore.collection(collections.teamSchedulingActions).doc(action.actionId), patch, { merge: true });
          return { ...action, ...patch };
        }
        if (!runnableTypes.has(action.actionType)) return action;
        if (["availability_follow_up", "leader_summary"].includes(action.actionType)) {
          const terminalLegacyUnsupported = canAuthorizeHistoricalEmail(action) && action.enabled === false &&
            action.result?.reason === "notification_delivery_disabled" && action.result?.waitingForDelivery === true;
          const emailBoundary = Date.parse(currentDefaults.availabilityEmailDeliveryActivatedAt || "");
          const eligibleState = ["pending", "retryable_failure", "claimed"].includes(action.state);
          const futureAuthorized = currentDefaults.availabilityEmailDeliveryEnabled === true &&
            Number.isFinite(emailBoundary) && Date.parse(action.dueAt || "") >= emailBoundary &&
            (action.enabled || ["Automatic availability email is disabled.",
              "Email delivery remains disabled until an authorized live run."].includes(action.lastError) || terminalLegacyUnsupported);
          const restoreLegacy = terminalLegacyUnsupported && currentDefaults.availabilityEmailDeliveryEnabled === true;
          const deliveryAuthorization = action.deliveryAuthorization ||
            ((futureAuthorized && eligibleState) || (restoreLegacy && futureAuthorized) ? {
              kind: "automatic", authorizedAt: now().toISOString(),
              activationBoundaryAt: currentDefaults.availabilityEmailDeliveryActivatedAt, authorizedBy: null,
            } : null);
          if (terminalLegacyUnsupported && currentDefaults.availabilityEmailDeliveryEnabled === true) {
            const enable = Boolean(deliveryAuthorization) && futureAuthorized;
            const patch = enable
              ? { state: "pending", enabled: true, deliveryAuthorization, requiresCatchUpAuthorization: false,
                  lastError: null, result: { lifecycle: "ready_after_compatibility_upgrade" }, updatedAt: now().toISOString() }
              : { state: "review_required", enabled: false, requiresCatchUpAuthorization: true,
                  lastError: "This action predates email activation and needs explicit administrator catch-up authorization.", updatedAt: now().toISOString() };
            transaction.set(firestore.collection(collections.teamSchedulingActions).doc(action.actionId), patch, { merge: true });
            return { ...action, ...patch };
          }
          const needsCatchUp = currentDefaults.availabilityEmailDeliveryEnabled === true &&
            Number.isFinite(emailBoundary) && Date.parse(action.dueAt || "") < emailBoundary &&
            Boolean(action.relatedFormId || cycle.availabilityFormIds?.length) &&
            !deliveryAuthorization && canAuthorizeHistoricalEmail(action);
          if (needsCatchUp && action.requiresCatchUpAuthorization !== true) {
            const patch = { requiresCatchUpAuthorization: true,
              lastError: "This action predates email activation and needs explicit administrator catch-up authorization.",
              updatedAt: now().toISOString() };
            transaction.set(firestore.collection(collections.teamSchedulingActions).doc(action.actionId), patch, { merge: true });
            return { ...action, ...patch };
          }
          if (deliveryAuthorization && action.state !== "claimed" && ["pending", "retryable_failure"].includes(action.state)) {
            const shouldEnable = currentDefaults.availabilityEmailDeliveryEnabled === true;
            const clearDeliveryGateError = ["Automatic availability email is disabled.",
              "Email delivery remains disabled until an authorized live run.",
              "This action predates email activation and needs explicit administrator catch-up authorization."].includes(action.lastError);
            if (!action.deliveryAuthorization || action.enabled !== shouldEnable || action.requiresCatchUpAuthorization || clearDeliveryGateError) {
              const patch = { deliveryAuthorization, requiresCatchUpAuthorization: false,
                enabled: shouldEnable, ...(clearDeliveryGateError ? { lastError: null } : {}), updatedAt: now().toISOString() };
              transaction.set(firestore.collection(collections.teamSchedulingActions).doc(action.actionId), patch, { merge: true });
              return { ...action, ...patch };
            }
          }
          return action;
        }
        if (["completed", "skipped", "review_required", "canceled", "permanent_failure"].includes(action.state)) return action;
        const dueAt = Date.parse(action.dueAt || "");
        if (action.state === "retryable_failure" || action.state === "claimed" || action.state === "pending") return action;
        const timing = action.actionType === "availability_request"
          ? timingForAction({ action, cycle, activationAt, now: now() })
          : { eligible: dueAt >= Date.parse(activationAt || ""), reason: "The action date predates automation activation; leader review is required." };
        const shouldRun = timing.eligible;
        const nextState = shouldRun ? "pending" : "review_required";
        const reason = shouldRun ? null : timing.reason;
        if (action.enabled !== shouldRun || action.state !== nextState || (reason && action.lastError !== reason)) {
          transaction.set(firestore.collection(collections.teamSchedulingActions).doc(action.actionId), {
            enabled: shouldRun,
            state: nextState,
            ...(reason ? { lastError: reason } : {}),
            updatedAt: now().toISOString(),
          }, { merge: true });
        }
        return { ...action, enabled: shouldRun, state: nextState, ...(reason ? { lastError: reason } : {}) };
      });
      return { status: "existing", cycle: { ...cycle, automationEnabled: true,
        automaticDraftPreparationEnabled: prepareEnabled,
        automaticDraftPreparationActivationBoundaryAt: preparationBoundary,
        activationBoundaryAt: activationAt }, actions: updatedActions };
    });
  };

  const matchesScope = (action, scope = {}) =>
    (!scope.churchId || action.churchId === scope.churchId) &&
    (!scope.teamId || action.teamId === scope.teamId) &&
    (!scope.periodId || action.periodId === scope.periodId) &&
    (!scope.requestedCycleId || action.cycleId === scope.requestedCycleId || action.actionType === "upcoming_service_reminder");

  const claimAction = async ({ candidate, runId, claimToken, scope }) => {
    const actionRef = firestore.collection(collections.teamSchedulingActions).doc(candidate.actionId);
    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(actionRef);
      if (!snapshot.exists) return null;
      const current = { actionId: snapshot.id, ...snapshot.data() };
      if (!matchesScope(current, scope)) return null;
      if (current.manualDeliveryInProgress) {
        const manualLeaseExpiresAt = Date.parse(current.manualDeliveryInProgress.claimExpiresAt || "");
        if (Number.isFinite(manualLeaseExpiresAt) && manualLeaseExpiresAt > now().getTime()) return null;
        const timestamp = now().toISOString();
        transaction.set(actionRef, {
          state: "review_required",
          enabled: false,
          claimToken: null,
          claimOwner: null,
          claimedAt: null,
          claimExpiresAt: null,
          manualDeliveryInProgress: null,
          manualDeliveryReviewRequiredAt: timestamp,
          lastError: "A manual schedule email may have stopped while sending. Review delivery history before sending again.",
          result: { ...(current.result || {}), lifecycle: "manual_schedule_delivery_review_required" },
          updatedAt: timestamp,
        }, { merge: true });
        return { manualReviewRequired: true, actionId: current.actionId };
      }
      const stateIsClaimable = ["pending", "retryable_failure", "claimed"].includes(current.state);
      const leaseStillActive = current.state === "claimed" && Date.parse(current.claimExpiresAt || "") > now().getTime();
      if (!current.enabled || !stateIsClaimable || leaseStillActive || Date.parse(current.dueAt || "") > now().getTime() ||
          Date.parse(current.nextAttemptAt || "") > now().getTime()) return null;
      if (Number(current.attemptCount || 0) >= limits.maxAttempts) {
        const timestamp = now().toISOString();
        transaction.set(actionRef, {
          state: "review_required",
          enabled: false,
          claimToken: null,
          claimOwner: null,
          claimedAt: null,
          claimExpiresAt: null,
          nextAttemptAt: null,
          lastError: "The maximum number of interrupted or failed attempts was reached. Leader review is required.",
          lastFailureClassification: "attempts_exhausted",
          updatedAt: timestamp,
        }, { merge: true });
        return { exhausted: true };
      }
      const claimedAt = now().toISOString();
      const claimExpiresAt = new Date(now().getTime() + limits.claimLeaseMs).toISOString();
      const next = {
        state: "claimed",
        claimToken,
        claimOwner: runId,
        claimedAt,
        claimExpiresAt,
        attemptCount: Number(current.attemptCount || 0) + 1,
        lastAttemptAt: claimedAt,
        updatedAt: claimedAt,
      };
      transaction.set(actionRef, next, { merge: true });
      return { ...current, ...next };
    });
  };

  const recoverExpiredManualScheduleEmailIntents = async (actionId) => {
    const docs = await firestore.collection(collections.notificationIntents)
      .where("operationId", "==", actionId).limit(501).get();
    let recoveredCount = 0;
    for (const doc of docs.docs) {
      const row = doc.data();
      if (row.status !== "sending") continue;
      const coverageRefs = (row.assignmentCoverage || []).map((slot) =>
        slot?.id ? firestore.collection(collections.notificationDeliveries).doc(slot.id) : null).filter(Boolean);
      const recovered = await recoverExpiredSchedulingEmailLease({ db: firestore, ref: doc.ref, coverageRefs,
        timestamp: () => now().toISOString(), now });
      if (recovered.recovered) recoveredCount += 1;
    }
    return recoveredCount;
  };

  const renewClaim = async ({ action, claimToken }) => {
    const actionRef = firestore.collection(collections.teamSchedulingActions).doc(action.actionId);
    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(actionRef);
      if (!snapshot.exists) return false;
      const current = snapshot.data();
      const expiresAt = Date.parse(current.claimExpiresAt || "");
      if (current.state !== "claimed" || current.claimToken !== claimToken || !Number.isFinite(expiresAt) || expiresAt <= now().getTime()) return false;
      const timestamp = now().toISOString();
      transaction.set(actionRef, {
        claimExpiresAt: new Date(now().getTime() + limits.claimLeaseMs).toISOString(),
        claimHeartbeatAt: timestamp,
        updatedAt: timestamp,
      }, { merge: true });
      return true;
    });
  };

  const finalizeAction = async ({ action, claimToken, state, result = null, error = null, retryAt = null,
    enabledOverride, releaseAttempt = false, enableEmailDelivery = false, enableAvailabilitySms = false, deliveryAuthorization = null,
    requiresCatchUpAuthorization = false, enableDraftReadyNotification = false,
    draftReadyNotificationAuthorization = null }) => {
    const actionRef = firestore.collection(collections.teamSchedulingActions).doc(action.actionId);
    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(actionRef);
      if (!snapshot.exists) return false;
      const current = snapshot.data();
      const leaseExpiresAt = Date.parse(current.claimExpiresAt || "");
      if (current.state !== "claimed" || current.claimToken !== claimToken ||
          !Number.isFinite(leaseExpiresAt) || leaseExpiresAt <= now().getTime()) return false;
      const cycleRef = result?.formId || result?.scheduleId
        ? firestore.collection(collections.teamSchedulingCycles).doc(action.cycleId)
        : null;
      const cycleSnapshot = cycleRef ? await transaction.get(cycleRef) : null;
      const emailDeliveryRef = action.actionType === "availability_request" && result?.formId
        ? firestore.collection(collections.teamSchedulingActions).doc(schedulingActionIdFor(action.cycleId, "availability_email_delivery"))
        : null;
      const emailDeliverySnapshot = emailDeliveryRef ? await transaction.get(emailDeliveryRef) : null;
      const draftReadyNotificationRef = action.actionType === "prepare_schedule_draft" &&
        state === "completed" && result?.scheduleId
        ? firestore.collection(collections.teamSchedulingActions).doc(schedulingActionIdFor(action.cycleId, "draft_ready_notification"))
        : null;
      const draftReadyNotificationSnapshot = draftReadyNotificationRef
        ? await transaction.get(draftReadyNotificationRef) : null;
      const linkedActions = (result?.formId || result?.skipped) && action.actionType === "availability_request"
        ? await Promise.all(["availability_follow_up", "leader_summary"].map((actionType) => {
          const ref = firestore.collection(collections.teamSchedulingActions).doc(schedulingActionIdFor(action.cycleId, actionType));
          return transaction.get(ref).then((snapshot) => ({ ref, snapshot }));
        }))
        : [];
      const timestamp = now().toISOString();
      const patch = {
        state,
        ...(releaseAttempt ? { attemptCount: Math.max(0, Number(current.attemptCount || 0) - 1) } : {}),
        enabled: enabledOverride === undefined ? state === "retryable_failure" : enabledOverride,
        claimToken: null,
        claimOwner: null,
        claimedAt: null,
        claimExpiresAt: null,
        lastError: error,
        updatedAt: timestamp,
        ...(state === "completed" || state === "skipped" ? { completedAt: timestamp } : {}),
        ...(result ? { result } : {}),
        ...(result?.formId ? { relatedFormId: result.formId } : {}),
        ...(result?.scheduleId ? { relatedScheduleId: result.scheduleId } : {}),
        ...(result?.failureClass ? { lastFailureClassification: result.failureClass } :
          state === "completed" ? { lastFailureClassification: null } : {}),
        ...(result?.catchUpRequired ? { requiresCatchUpAuthorization: true, deliveryAuthorization: null } : {}),
        ...(result?.reason === "catch_up_authorization_required"
          ? { requiresCatchUpAuthorization: true }
          : {}),
        ...(retryAt ? { nextAttemptAt: retryAt } : {}),
        ...(!retryAt ? { nextAttemptAt: null } : {}),
      };
      transaction.set(actionRef, patch, { merge: true });
      if (cycleRef && cycleSnapshot?.exists) {
        const cycle = cycleSnapshot.data();
        const formIds = result?.formId
          ? stableUnique([...(cycle.availabilityFormIds || []), result.formId])
          : cycle.availabilityFormIds || [];
        const scheduleIds = result?.scheduleId
          ? stableUnique([...(cycle.scheduleIds || []), result.scheduleId])
          : cycle.scheduleIds || [];
        transaction.set(cycleRef, { availabilityFormIds: formIds, scheduleIds, updatedAt: timestamp }, { merge: true });
      }
      if (emailDeliverySnapshot?.exists) {
        const currentDelivery = emailDeliverySnapshot.data();
        if (["planned", "pending"].includes(currentDelivery.state) && !currentDelivery.lastFailureClassification) {
          transaction.set(emailDeliveryRef, {
            state: currentDelivery.state === "retryable_failure" ? "retryable_failure" : "pending",
            enabled: (enableEmailDelivery && Boolean(deliveryAuthorization)) || enableAvailabilitySms,
            relatedFormId: result.formId,
            dueAt: currentDelivery.dueAt || action.dueAt,
            ...(deliveryAuthorization && !currentDelivery.deliveryAuthorization ? { deliveryAuthorization } : {}),
            requiresCatchUpAuthorization,
            result: { ...(currentDelivery.result || {}), lifecycle: "awaiting_availability_delivery",
              ...(requiresCatchUpAuthorization ? { reason: "catch_up_authorization_required" } : {}) },
            lastError: deliveryAuthorization || enableAvailabilitySms ? null : requiresCatchUpAuthorization
              ? "This open availability request needs explicit administrator catch-up authorization."
              : "No authorized availability delivery channel is selected.",
            updatedAt: timestamp,
          }, { merge: true });
        } else if (currentDelivery.state === "claimed" && !currentDelivery.relatedFormId) {
          transaction.set(emailDeliveryRef, { relatedFormId: result.formId, updatedAt: timestamp }, { merge: true });
        }
      }
      if (draftReadyNotificationSnapshot?.exists) {
        const currentNotification = draftReadyNotificationSnapshot.data();
        if (["planned", "pending", "retryable_failure"].includes(currentNotification.state) &&
            !currentNotification.requiresCatchUpAuthorization) {
          transaction.set(draftReadyNotificationRef, {
            state: currentNotification.state === "retryable_failure" ? "retryable_failure" : "pending",
            enabled: enableDraftReadyNotification && Boolean(draftReadyNotificationAuthorization),
            relatedScheduleId: result.scheduleId,
            dueAt: currentNotification.dueAt || action.dueAt,
            deliveryAuthorization: draftReadyNotificationAuthorization || currentNotification.deliveryAuthorization || null,
            result: { ...(currentNotification.result || {}), lifecycle: "awaiting_draft_ready_notification" },
            lastError: enableDraftReadyNotification ? null
              : "Email delivery remains disabled until an authorized live run.",
            updatedAt: timestamp,
          }, { merge: true });
        }
      }
      for (const { ref, snapshot } of linkedActions) {
        if (!snapshot.exists || ["completed", "skipped", "canceled", "permanent_failure", "claimed"].includes(snapshot.data().state)) continue;
        if (result.skipped) {
          transaction.set(ref, { state: "skipped", enabled: false, completedAt: timestamp,
            lastError: result.reason || "The availability request was skipped.",
            result: { lifecycle: "availability_request_skipped", reason: result.reason || "request_skipped" },
            updatedAt: timestamp }, { merge: true });
        } else {
          transaction.set(ref, { relatedFormId: result.formId, updatedAt: timestamp }, { merge: true });
        }
      }
      return true;
    });
  };

  const revalidate = async (action) => {
    if (action.actionType === "upcoming_service_reminder") {
      return { eligible: true, upcomingServiceReminder: true };
    }
    if (action.actionType === "assignment_confirmation_follow_up") {
      return { eligible: true, assignmentConfirmationFollowUp: true };
    }
    if (action.actionType === "published_schedule_assignment_notification") {
      return { eligible: true, publishedScheduleNotification: true };
    }
    if (action.actionType === "manual_schedule_assignment_email") {
      return { eligible: true, manualScheduleEmailOperation: true };
    }
    const [church, defaults, team, override, cycle] = await Promise.all([
      getData(collections.churches, action.churchId),
      getData(collections.teamSchedulingAutomationSettings, settingsId(action.churchId)),
      getData(collections.teams, action.teamId),
      getData(collections.teamSchedulingAutomationSettings, settingsId(action.churchId, action.teamId)),
      getData(collections.teamSchedulingCycles, action.cycleId),
    ]);
    if (action.actionType === "draft_ready_notification") {
      const prepareAction = await getData(collections.teamSchedulingActions,
        schedulingActionIdFor(action.cycleId, "prepare_schedule_draft"));
      return { eligible: true, cycle: cycle || { cycleId: action.cycleId, periodId: action.periodId }, prepareAction };
    }
    if (!church || church.archivedAt || !defaults?.availabilityAutomationEnabled) {
      return { eligible: false, reason: "Church availability automation is disabled." };
    }
    if (!team || team.churchId !== action.churchId || team.archivedAt) return { eligible: false, reason: "Team is archived or unavailable." };
    const effective = resolveEffectiveSchedulingSettings({ defaults, override: override || { mode: "inherit" } });
    if (!effective.enabled) return { eligible: false, reason: "Availability automation is disabled for this team." };
    if (action.actionType === "prepare_schedule_draft") {
      const preparationBoundary = defaults.automaticDraftPreparationActivatedAt || null;
      if (!automaticDraftPreparationEnabled(defaults, override)) {
        return { eligible: false, reason: "Automatic draft preparation is disabled for this church or team." };
      }
      if (!cycle || cycle.churchId !== action.churchId || cycle.teamId !== action.teamId ||
          !cycle.automationEnabled || !cycle.automaticDraftPreparationEnabled ||
          cycle.automaticDraftPreparationActivationBoundaryAt !== preparationBoundary ||
          (action.requiresPreparationAuthorization === true && !hasPreparationAuthorization(action, preparationBoundary))) {
        return { eligible: false, reason: "The saved cycle is not eligible under the current draft preparation activation." };
      }
      const localToday = calendarDateInTimeZone(now(), church.serviceTimeZone || "UTC");
      if (preparationNeedsAuthorization({ action, cycle, activationAt: preparationBoundary, localDate: localToday }) &&
          !hasPreparationAuthorization(action, preparationBoundary)) {
        return { eligible: false, reason: "This cycle requires explicit leader authorization before automatic preparation." };
      }
      if (Date.parse(action.dueAt || "") > now().getTime()) {
        return { eligible: false, reason: "The configured preparation date has not arrived." };
      }
      const responseDeadline = Date.parse(cycle.deadlines?.availabilityResponse?.dueAt || "");
      if (!Number.isFinite(responseDeadline) || responseDeadline > now().getTime()) {
        return { eligible: false, reason: "The cycle availability response deadline has not passed." };
      }
      if (String(cycle.periodEnd || "") < localToday) {
        return { eligible: false, reason: "This scheduling period has ended and needs leader review." };
      }
      return { eligible: true, church, defaults, team, cycle };
    }
    const leaderSummary = action.actionType === "leader_summary";
    const emailAction = ["availability_email_delivery", "availability_follow_up", "leader_summary"].includes(action.actionType);
    if (leaderSummary && defaults.availabilityEmailDeliveryEnabled !== true) {
      return { eligible: false, reason: "Automatic availability email is disabled for this church." };
    }
    if (leaderSummary && (!action.deliveryAuthorization ||
        !["automatic", "catch_up"].includes(action.deliveryAuthorization.kind) ||
        !Number.isFinite(Date.parse(action.deliveryAuthorization.authorizedAt || "")) ||
        !Number.isFinite(Date.parse(action.deliveryAuthorization.activationBoundaryAt || "")))) {
      return { eligible: false, reason: "This open availability notification needs explicit administrator catch-up authorization." };
    }
    if (action.actionType === "availability_request" && defaults.availabilityFormCreationEnabled !== true) {
      return { eligible: false, reason: "Automatic availability form creation is disabled for this church." };
    }
    if (!cycle || cycle.churchId !== action.churchId || cycle.teamId !== action.teamId || !cycle.automationEnabled ||
        (action.actionType === "availability_request" && cycle.activationBoundaryAt !== defaults.availabilityAutomationActivatedAt)) {
      return { eligible: false, reason: "The saved cycle is not eligible under the current activation." };
    }
    if (action.actionType === "availability_request") {
      const timing = timingForAction({ action, cycle, activationAt: defaults.availabilityAutomationActivatedAt, now: now() });
      if (!timing.eligible) return { eligible: false, reason: timing.reason };
    }
    const responseDeadline = Date.parse(cycle.deadlines?.availabilityResponse?.dueAt || "");
    if (responseDeadline <= now().getTime()) return { eligible: false, reason: "The availability response window has expired." };
    const schedules = await firestore.collection(collections.teamSchedules)
      .where("churchId", "==", action.churchId)
      .where("teamId", "==", action.teamId)
      .limit(500)
      .select("startDate", "endDate", "published", "archivedAt", "occurrences")
      .get();
    if (schedules.size >= 500) {
      return { eligible: false, reason: "The schedule review exceeded its safe read limit; a leader must review this cycle." };
    }
    const published = schedules.docs.some((doc) => {
      const schedule = doc.data();
      if (schedule.archivedAt || schedule.published === false) return false;
      if (String(schedule.startDate || "") <= action.periodEnd && String(schedule.endDate || "") >= action.periodStart) return true;
      return (schedule.occurrences || []).some((occurrence) => {
        const localDate = occurrence.serviceDate || (occurrence.startsAt
          ? calendarDateInTimeZone(occurrence.startsAt, action.serviceTimeZone || "UTC")
          : "");
        return localDate >= action.periodStart && localDate <= action.periodEnd;
      });
    });
    if (published) return { eligible: false, reason: "A published schedule already exists for this period." };
    const notificationPurpose = action.actionType === "availability_follow_up" ? "availability_follow_up" : "availability_request";
    const selectedChannels = emailAction && !leaderSummary
      ? availabilityChannels(defaults, override, notificationPurpose)
      : { email: leaderSummary, sms: false, channel: leaderSummary ? "email" : "off" };
    return { eligible: true, church, defaults, team, cycle, selectedChannels,
      automaticEmailAuthorized: Boolean(action.deliveryAuthorization && ["automatic", "catch_up"].includes(action.deliveryAuthorization.kind)),
      automaticSmsAuthorized: defaults.automaticSmsDeliveryEnabled === true && Boolean(defaults.automaticSmsDeliveryAuthorizedBy) };
  };

  const discoverAndEnsure = async ({ dryRun, churchId, teamId, periodId, requestedCycleId, deadlineAt, signal, mode }) => {
    const scoped = Boolean(churchId || teamId || periodId || requestedCycleId);
    const persistCursors = !dryRun && !scoped;
    const stateId = `${processorStateNamespace}-cycle-discovery`;
    const initialChurchCursor = scoped ? { value: "", revision: 0 } : await readCursor(stateId);
    let churchCursor = initialChurchCursor;
    let churchQuery = firestore.collection(collections.teamSchedulingAutomationSettings)
      .where("scopeType", "==", "church_defaults")
      .where("availabilityAutomationEnabled", "==", true)
      .orderBy("churchId");
    if (churchId) churchQuery = churchQuery.where("churchId", "==", churchId);
    const defaultDocs = churchId
      ? (await churchQuery.limit(1).get()).docs
      : await readPage({ query: churchQuery, cursor: churchCursor.value, limit: limits.churches });
    const eligibleDefaultDocs = defaultDocs.filter((doc) => {
      const data = doc.data();
      return data.scopeType === "church_defaults" && data.availabilityAutomationEnabled === true;
    });
    const summary = { churchesExamined: 0, teamsExamined: 0, cyclesCreated: 0, cyclesReused: 0, actionsReady: 0, actionsHeldForReview: 0, scopesSkipped: 0, discoveryIncomplete: false };
    const actions = [];
    let totalTeamScopes = 0;
    for (const defaultsDoc of eligibleDefaultDocs) {
      if (signal?.aborted || now().getTime() >= deadlineAt ||
          summary.cyclesCreated >= limits.cyclesPerRun || totalTeamScopes >= limits.maxTeamScopesPerRun) {
        summary.discoveryIncomplete = true;
        break;
      }
      const defaults = { id: defaultsDoc.id, ...defaultsDoc.data() };
      const currentChurchId = String(defaults.churchId || "");
      if (!currentChurchId) continue;
      summary.churchesExamined += 1;
      const church = await getData(collections.churches, currentChurchId);
      if (!church || church.archivedAt || (church.status && church.status !== "active")) {
        summary.scopesSkipped += 1;
        if (!scoped && currentChurchId) {
          const saved = await saveCursor({ id: stateId, expectedRevision: churchCursor.revision,
            value: currentChurchId, shouldPersist: persistCursors });
          if (saved) churchCursor.revision += 1;
        }
        continue;
      }
      const timeZone = String(church.serviceTimeZone || "");
      let localDate;
      try {
        localDate = calendarDateInTimeZone(now(), timeZone);
      } catch (error) {
        summary.scopesSkipped += 1;
        logger.error({ event: "scheduling_processor.scope_skipped", churchId: currentChurchId,
          reason: "invalid_service_timezone", error: String(error?.message || error).slice(0, 120) });
        if (!scoped) {
          const saved = await saveCursor({ id: stateId, expectedRevision: churchCursor.revision,
            value: currentChurchId, shouldPersist: persistCursors });
          if (saved) churchCursor.revision += 1;
        }
        continue;
      }
      const teamCursor = !scoped ? await readCursor(teamCursorId(currentChurchId)) : { value: "", revision: 0 };
      let teamQuery = firestore.collection(collections.teams).where("churchId", "==", currentChurchId).orderBy("teamId");
      if (teamId) teamQuery = teamQuery.where("teamId", "==", teamId);
      const teamPageLimit = teamId
        ? 1
        : Math.min(scoped ? limits.maxTeamScopesPerRun : limits.teamsPerChurch, limits.maxTeamScopesPerRun - totalTeamScopes);
      const teamDocs = teamId
        ? (await teamQuery.limit(1).get()).docs
        : await readPage({ query: teamQuery, cursor: teamCursor.value, limit: teamPageLimit });
      const teams = teamDocs
        .map((doc) => ({ teamId: doc.id, ...doc.data() }));
      let lastTeamProcessed = "";
      let churchComplete = true;
      for (const team of teams) {
        if (signal?.aborted || now().getTime() >= deadlineAt ||
            summary.cyclesCreated >= limits.cyclesPerRun || totalTeamScopes >= limits.maxTeamScopesPerRun) {
          churchComplete = false;
          summary.discoveryIncomplete = true;
          break;
        }
        if (team.archivedAt || (teamId && team.teamId !== teamId)) {
          lastTeamProcessed = team.teamId;
          continue;
        }
        totalTeamScopes += 1;
        summary.teamsExamined += 1;
        const override = await getData(collections.teamSchedulingAutomationSettings, settingsId(currentChurchId, team.teamId));
        let effective;
        try {
          effective = resolveEffectiveSchedulingSettings({ defaults, override: override || { mode: "inherit" } });
        } catch (error) {
          summary.scopesSkipped += 1;
          lastTeamProcessed = team.teamId;
          logger.error({ event: "scheduling_processor.scope_skipped", churchId: currentChurchId, teamId: team.teamId,
            reason: "invalid_scheduling_configuration", error: String(error?.message || error).slice(0, 120) });
          continue;
        }
        if (!effective.enabled) { summary.scopesSkipped += 1; lastTeamProcessed = team.teamId; continue; }
        const periodIds = periodId ? [periodId] : Array.from({ length: limits.lookAheadMonths }, (_, index) => periodForOffset(localDate, index + 1));
        let teamComplete = true;
        for (const targetPeriodId of periodIds) {
          if (signal?.aborted || now().getTime() >= deadlineAt ||
              summary.cyclesCreated >= limits.cyclesPerRun) {
            teamComplete = false;
            churchComplete = false;
            summary.discoveryIncomplete = true;
            break;
          }
          try {
            const planned = planSchedulingCycle({ churchId: currentChurchId, teamId: team.teamId, periodId: targetPeriodId,
              serviceTimeZone: timeZone, effective, createdAt: now().toISOString(), createdBy: null });
            if (requestedCycleId && planned.cycle.cycleId !== requestedCycleId) continue;
            const requestAction = planned.actions.find((action) => action.actionType === "availability_request");
            if (!requestAction) continue;
            const existing = await getData(collections.teamSchedulingCycles, cycleId(currentChurchId, team.teamId, targetPeriodId));
            if (dryRun) {
              const timing = timingForAction({ action: requestAction, cycle: planned.cycle,
                activationAt: defaults.availabilityAutomationActivatedAt, now: now() });
              const projectedState = timing.eligible ? "pending" : "review_required";
              const availabilityPreview = defaults.availabilityFormCreationEnabled && timing.eligible
                ? await createAvailabilityRequest({
                  churchId: currentChurchId,
                  teamId: team.teamId,
                  cycle: existing || planned.cycle,
                  operationId: `scheduling-availability-${planned.cycle.cycleId}`,
                  dryRun: true,
                })
                : null;
              const why = !defaults.availabilityFormCreationEnabled
                ? "Automatic form creation is disabled."
                : projectedState === "pending"
                  ? existing ? "Existing cycle is retained; eligible due actions will be claimed." : "Cycle and request action are eligible to be ensured."
                  : timing.reason;
              actions.push({ churchId: currentChurchId, teamId: team.teamId, periodId: targetPeriodId,
                cycleId: planned.cycle.cycleId, actionType: requestAction.actionType,
                dueAt: requestAction.dueAt, existingCycle: Boolean(existing), wouldBe: existing ? "reuse" : "ensure",
                projectedState: defaults.availabilityFormCreationEnabled ? projectedState : "disabled", why,
                availabilityPreview });
              const emailAction = planned.actions.find((action) => action.actionType === "availability_email_delivery");
              const savedEmailAction = existing && emailAction
                ? await getData(collections.teamSchedulingActions, emailAction.actionId)
                : null;
              const savedRequestAction = existing
                ? await getData(collections.teamSchedulingActions, requestAction.actionId)
                : null;
              const hasForm = Boolean(savedEmailAction?.relatedFormId || savedRequestAction?.relatedFormId);
              const emailWhy = savedEmailAction?.state === "completed"
                ? "Initial availability email processing is complete; it will not replay."
                : savedEmailAction?.state === "review_required" || savedEmailAction?.result?.uncertainCount
                  ? "An earlier provider outcome needs review; it will not be resent automatically."
                  : !automaticEmailDeliveryEnabled
                    ? "The SCHEDULING_AUTOMATION_EMAIL_ENABLED server gate is off."
                    : !defaults.availabilityEmailDeliveryEnabled
                      ? "Automatic availability email is disabled in church settings."
                      : !emailDeliveryConfigured
                          ? "Resend is not configured on this server."
                          : !hasForm
                            ? "A form and personalized recipients must be prepared first."
                            : timing.eligible ? "The delivery action is eligible for explicit live execution." : timing.reason;
              actions.push({ churchId: currentChurchId, teamId: team.teamId, periodId: targetPeriodId,
                cycleId: planned.cycle.cycleId, actionType: "availability_email_delivery",
                dueAt: savedEmailAction?.dueAt || emailAction?.dueAt || null,
                existingCycle: Boolean(existing), wouldBe: savedEmailAction ? "reuse" : existing ? "upgrade" : "ensure",
                projectedState: savedEmailAction?.state || (automaticEmailDeliveryEnabled && emailDeliveryConfigured &&
                  defaults.availabilityEmailDeliveryEnabled && hasForm && timing.eligible ? "pending" : "disabled"),
                why: emailWhy });
              const formIdForPreview = savedEmailAction?.relatedFormId || savedRequestAction?.relatedFormId || availabilityPreview?.formId || "";
              const emailActivationAt = Date.parse(defaults.availabilityEmailDeliveryActivatedAt || "");
              for (const purpose of ["availability_follow_up", "leader_summary"]) {
                const plannedAction = planned.actions.find((action) => action.actionType === purpose);
                const savedAction = existing && plannedAction
                  ? await getData(collections.teamSchedulingActions, plannedAction.actionId)
                  : null;
                const actionAuthorized = Boolean(savedAction?.deliveryAuthorization) ||
                  (Number.isFinite(emailActivationAt) && Date.parse(plannedAction?.dueAt || "") >= emailActivationAt &&
                    defaults.availabilityEmailDeliveryEnabled === true);
                const purposePreview = existing && formIdForPreview && defaults.availabilityEmailDeliveryEnabled === true
                  ? await previewAvailabilityEmails({ churchId: currentChurchId, teamId: team.teamId,
                    cycle: existing || planned.cycle, formId: formIdForPreview, purpose, now })
                  : { eligible: false, purpose, reason: !existing
                    ? purpose === "availability_follow_up"
                      ? "Nonresponders are determined after the initial request; this future cycle has no response data yet."
                      : "Response totals are calculated after this cycle creates its availability form."
                    : !defaults.availabilityEmailDeliveryEnabled
                    ? "Automatic availability email is disabled in church settings."
                    : "The availability form and personalized requests must be prepared first." };
                const savedReason = savedAction?.result?.reason || "";
                const unsupportedHistory = savedReason === "notification_delivery_disabled" &&
                  savedAction?.result?.waitingForDelivery === true;
                actions.push({ churchId: currentChurchId, teamId: team.teamId, periodId: targetPeriodId,
                  cycleId: planned.cycle.cycleId, actionType: purpose,
                  dueAt: savedAction?.dueAt || plannedAction?.dueAt || null,
                  existingCycle: Boolean(existing), wouldBe: savedAction ? "reuse" : existing ? "reuse" : "ensure",
                  projectedState: savedAction?.state || (actionAuthorized ? "pending" : "waiting_for_authorization"),
                  why: savedAction?.state === "completed"
                    ? "This notification action is complete and will not replay."
                    : savedAction?.state === "review_required" && !unsupportedHistory
                      ? "This action requires leader review and will not reopen automatically."
                      : unsupportedHistory && !actionAuthorized
                        ? "This earlier action needs explicit administrator catch-up authorization."
                        : purposePreview.reason || (purposePreview.eligible
                          ? `${purpose === "availability_follow_up" ? "Reminder" : "Leader summary"} eligibility is previewed from current records.`
                          : "This notification is not currently eligible."),
                  availabilityPreview: purposePreview });
              }
              const prepareAction = planned.actions.find((action) => action.actionType === "prepare_schedule_draft");
              const savedPrepareAction = existing && prepareAction
                ? await getData(collections.teamSchedulingActions, prepareAction.actionId)
                : null;
              const prepareEnabled = automaticDraftPreparationEnabled(defaults, override);
              const preparationBoundary = Date.parse(defaults.automaticDraftPreparationActivatedAt || "");
              const prepareAuthorizationNeeded = preparationNeedsAuthorization({
                action: savedPrepareAction || prepareAction,
                cycle: existing || planned.cycle,
                activationAt: defaults.automaticDraftPreparationActivatedAt,
                localDate,
              }) && !hasPreparationAuthorization(savedPrepareAction || prepareAction,
                defaults.automaticDraftPreparationActivatedAt || null);
              const prepareTimingEligible = prepareEnabled && Number.isFinite(preparationBoundary) &&
                Date.parse(prepareAction?.dueAt || "") >= preparationBoundary && !prepareAuthorizationNeeded;
              let preparationPreview;
              try {
                preparationPreview = await prepareScheduleDraft({
                  churchId: currentChurchId, teamId: team.teamId, cycle: existing || planned.cycle,
                  action: savedPrepareAction || prepareAction, dryRun: true, now,
                });
              } catch (error) {
                if (!error?.reviewRequired) throw error;
                preparationPreview = { eligible: false, reason: String(error.safeMessage || error.message || "Leader review is required.") };
              }
              actions.push({ churchId: currentChurchId, teamId: team.teamId, periodId: targetPeriodId,
                cycleId: planned.cycle.cycleId, actionType: "prepare_schedule_draft",
                dueAt: savedPrepareAction?.dueAt || prepareAction?.dueAt || null,
                existingCycle: Boolean(existing), wouldBe: savedPrepareAction ? "reuse" : existing ? "reuse" : "ensure",
                projectedState: savedPrepareAction?.state || !prepareEnabled ? "disabled"
                  : prepareAuthorizationNeeded ? "review_required" : prepareTimingEligible ? "pending" : "waiting_for_activation",
                why: !prepareEnabled ? "Automatic draft preparation is disabled for this church or team."
                  : prepareAuthorizationNeeded ? "This cycle predates preparation activation or its period has started and needs an explicit decision."
                    : prepareTimingEligible ? "The configured preparation action is available; the preview does not claim or save anything."
                      : "Automatic draft preparation becomes eligible after it is enabled before the preparation date.",
                preparationPreview,
              });
              const notificationAction = planned.actions.find((action) => action.actionType === "draft_ready_notification");
              const savedNotificationAction = existing && notificationAction
                ? await getData(collections.teamSchedulingActions, notificationAction.actionId) : null;
              const preparedScheduleId = savedNotificationAction?.relatedScheduleId ||
                (savedPrepareAction?.state === "completed"
                  ? savedPrepareAction.relatedScheduleId || savedPrepareAction.result?.scheduleId : "");
              const draftNotificationActivationAt = Date.parse(defaults.availabilityEmailDeliveryActivatedAt || "");
              const notificationEligible = Boolean(preparedScheduleId) &&
                defaults.availabilityEmailDeliveryEnabled === true && automaticEmailDeliveryEnabled &&
                emailDeliveryConfigured && Number.isFinite(draftNotificationActivationAt) &&
                Date.parse(notificationAction?.dueAt || "") >= draftNotificationActivationAt;
              actions.push({ churchId: currentChurchId, teamId: team.teamId, periodId: targetPeriodId,
                cycleId: planned.cycle.cycleId, actionType: "draft_ready_notification",
                dueAt: savedNotificationAction?.dueAt || notificationAction?.dueAt || null,
                existingCycle: Boolean(existing), wouldBe: savedNotificationAction ? "reuse" : existing ? "upgrade" : "ensure",
                projectedState: savedNotificationAction?.state || (!preparedScheduleId ? "waiting_for_preparation"
                  : notificationEligible ? "pending" : defaults.availabilityEmailDeliveryEnabled ? "waiting_for_authorization" : "waiting_for_email_delivery"),
                relatedScheduleId: preparedScheduleId || null,
                why: savedNotificationAction?.state === "completed"
                  ? "The draft-ready notification is complete and will not replay."
                  : !preparedScheduleId ? "The draft must be prepared before leaders can be notified."
                    : !defaults.availabilityEmailDeliveryEnabled ? "Email delivery is disabled; preparation can still complete."
                      : !automaticEmailDeliveryEnabled ? "The SCHEDULING_AUTOMATION_EMAIL_ENABLED server gate is off."
                        : !emailDeliveryConfigured ? "Email delivery is not configured on this server."
                          : notificationEligible ? "Live execution can deliver a separate notification after preparation."
                            : "This draft notification predates email activation and needs administrator review." });
              if (existing) summary.cyclesReused += 1;
              else summary.cyclesCreated += 1;
              continue;
            }
            const result = await ensureCycle({ churchId: currentChurchId, team, church, defaults, override,
              periodId: targetPeriodId, activationAt: defaults.availabilityAutomationActivatedAt, mode });
            if (result.status === "created") summary.cyclesCreated += 1;
            else if (result.status === "existing") summary.cyclesReused += 1;
            result.actions.forEach((action) => {
              if (["availability_request", "availability_follow_up", "leader_summary", "prepare_schedule_draft", "draft_ready_notification"].includes(action.actionType) && action.enabled && ["pending", "retryable_failure"].includes(action.state)) {
                summary.actionsReady += 1;
                actions.push(action);
              } else if (["availability_request", "availability_follow_up", "leader_summary", "prepare_schedule_draft", "draft_ready_notification"].includes(action.actionType) && action.state === "review_required") {
                summary.actionsHeldForReview += 1;
              }
            });
          } catch (error) {
            summary.scopesSkipped += 1;
            logger.error({ event: "scheduling_processor.scope_skipped", churchId: currentChurchId, teamId: team.teamId,
              periodId: targetPeriodId, reason: "cycle_planning_failed", error: String(error?.message || error).slice(0, 120) });
          }
        }
        if (!teamComplete) break;
        lastTeamProcessed = team.teamId;
      }
      if (!teamId && !scoped && teams.length === teamPageLimit && lastTeamProcessed) {
        const laterTeams = await teamQuery.startAfter(lastTeamProcessed).limit(1).get();
        if (!laterTeams.empty) {
          churchComplete = false;
          summary.discoveryIncomplete = true;
        }
      } else if (!teamId && scoped && teams.length === teamPageLimit && lastTeamProcessed) {
        const laterTeams = await teamQuery.startAfter(lastTeamProcessed).limit(1).get();
        if (!laterTeams.empty) summary.discoveryIncomplete = true;
      }
      if (!teamId && lastTeamProcessed && !scoped) {
        const saved = await saveCursor({ id: teamCursorId(currentChurchId), expectedRevision: teamCursor.revision,
          value: lastTeamProcessed, shouldPersist: persistCursors });
        if (saved) teamCursor.revision += 1;
      }
      if (!scoped && churchComplete) {
        const saved = await saveCursor({ id: stateId, expectedRevision: churchCursor.revision,
          value: currentChurchId, shouldPersist: persistCursors });
        if (saved) churchCursor.revision += 1;
      }
      if (!churchComplete) break;
    }
    return { summary, actions };
  };

  const discoverUpcomingServiceReminders = async ({ mode, churchId, teamId, periodId, deadlineAt, signal }) => {
    const dryRun = mode === "dry-run";
    const scoped = Boolean(churchId || teamId || periodId);
    const stateCollection = processorStateCollection;
    const readState = async (id) => {
      const row = await getData(stateCollection, id);
      return { revision: Number(row?.revision || 0), cursor: row?.cursor || null };
    };
    const saveState = async (id, state, cursor) => {
      if (dryRun) return;
      const ref = firestore.collection(stateCollection).doc(id);
      await firestore.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const revision = Number(snapshot.exists ? snapshot.data().revision || 0 : 0);
        if (revision !== state.revision) return;
        transaction.set(ref, { namespace: processorStateNamespace, cursor, revision: revision + 1,
          updatedAt: now().toISOString() }, { merge: false });
      });
    };
    const scopedDefaults = churchId
      ? [await getData(collections.teamSchedulingAutomationSettings, settingsId(churchId))].filter(Boolean)
      : null;
    const defaultsStateId = `${processorStateNamespace}-reminder-default-churches`;
    const defaultsState = scoped ? { revision: 0, cursor: null } : await readState(defaultsStateId);
    let defaultsQuery = firestore.collection(collections.teamSchedulingAutomationSettings)
      .where("scopeType", "==", "church_defaults")
      .where("automaticUpcomingServiceRemindersEnabled", "==", true)
      .where("availabilityAutomationEnabled", "==", true)
      .where("availabilityEmailDeliveryEnabled", "==", true)
      .orderBy("churchId", "asc");
    const defaultsDocs = scopedDefaults
      ? scopedDefaults.map((row) => ({ id: row.id, data: () => row }))
      : await readPage({ query: defaultsQuery, cursor: defaultsState.cursor || "", limit: limits.churches });
    const summary = { reminderChurchesExamined: 0, reminderTeamsExamined: 0,
      reminderSchedulesExamined: 0, reminderActionsPrepared: 0, reminderActionsEligible: 0,
      reminderActionsLateSkipped: 0, reminderDiscoveryIncomplete: false,
      reminderSchedulePagesDeferred: 0, reminderTeamPagesDeferred: 0 };
    const actions = [];
    let lastChurchId = "";
    const maxTeamScopes = Math.max(1, limits.maxTeamScopesPerRun);
    let teamScopes = 0;
    for (const defaultsDoc of defaultsDocs) {
      if (signal?.aborted || now().getTime() >= deadlineAt || teamScopes >= maxTeamScopes) {
        summary.reminderDiscoveryIncomplete = true;
        break;
      }
      const defaults = { id: defaultsDoc.id, ...defaultsDoc.data() };
      const currentChurchId = String(defaults.churchId || "");
      if (!currentChurchId || defaults.automaticUpcomingServiceRemindersEnabled !== true ||
          defaults.availabilityAutomationEnabled !== true || defaults.availabilityEmailDeliveryEnabled !== true) continue;
      const church = await getData(collections.churches, currentChurchId);
      if (!church || church.archivedAt || (church.status && church.status !== "active")) continue;
      let localToday;
      try { localToday = calendarDateInTimeZone(now(), church.serviceTimeZone || "UTC"); }
      catch { continue; }
      const horizon = addChurchCalendarDays(localToday, 14);
      summary.reminderChurchesExamined += 1;
      let teamsQuery = firestore.collection(collections.teams)
        .where("churchId", "==", currentChurchId).orderBy("teamId", "asc");
      if (teamId) teamsQuery = teamsQuery.where("teamId", "==", teamId);
      const teamStateId = `${processorStateNamespace}-reminder-team-page-${createHash("sha256").update(currentChurchId).digest("hex")}`;
      const teamState = await readState(teamStateId);
      const teamPage = teamId
        ? (await teamsQuery.limit(1).get()).docs
        : await readPage({ query: teamsQuery, cursor: teamState.cursor || "", limit: limits.teamsPerChurch });
      let lastTeamId = "";
      for (const teamDoc of teamPage) {
        if (signal?.aborted || now().getTime() >= deadlineAt || teamScopes >= maxTeamScopes) {
          summary.reminderDiscoveryIncomplete = true;
          break;
        }
        const team = { teamId: teamDoc.id, ...teamDoc.data() };
        lastTeamId = team.teamId;
        if (team.archivedAt || team.churchId !== currentChurchId || (teamId && team.teamId !== teamId)) continue;
        teamScopes += 1;
        summary.reminderTeamsExamined += 1;
        const override = await getData(collections.teamSchedulingAutomationSettings, settingsId(currentChurchId, team.teamId));
        const scheduleCursorId = `${processorStateNamespace}-reminder-schedule-page-${createHash("sha256").update(`${currentChurchId}|${team.teamId}`).digest("hex")}`;
        const scheduleState = await readState(scheduleCursorId);
        let schedulesQuery = firestore.collection(collections.teamSchedules)
          .where("churchId", "==", currentChurchId)
          .where("teamId", "==", team.teamId)
          .where("endDate", ">=", localToday)
          .where("startDate", "<=", horizon)
          .orderBy("endDate", "asc")
          .orderBy("startDate", "asc")
          .orderBy(FieldPath.documentId(), "asc");
        const schedulePageLimit = 100;
        let schedulePage = scheduleState.cursor
          ? await schedulesQuery.startAfter(scheduleState.cursor.endDate, scheduleState.cursor.startDate,
            scheduleState.cursor.scheduleId).limit(schedulePageLimit).get().then((result) => result.docs)
          : (await schedulesQuery.limit(schedulePageLimit).get()).docs;
        if (!schedulePage.length && scheduleState.cursor) schedulePage = (await schedulesQuery.limit(schedulePageLimit).get()).docs;
        let lastScheduleCursor = null;
        for (const scheduleDoc of schedulePage) {
          if (signal?.aborted || now().getTime() >= deadlineAt) {
            summary.reminderDiscoveryIncomplete = true;
            break;
          }
          const schedule = { scheduleId: scheduleDoc.id, ...scheduleDoc.data() };
          lastScheduleCursor = { endDate: schedule.endDate, startDate: schedule.startDate, scheduleId: scheduleDoc.id };
          summary.reminderSchedulesExamined += 1;
          if (schedule.archivedAt || schedule.published !== true || !schedule.publishedAt ||
              schedule.churchId !== currentChurchId || schedule.teamId !== team.teamId) continue;
          const publishedAtMs = Date.parse(schedule.publishedAt || "");
          if (!Number.isFinite(publishedAtMs)) continue;
          const groups = new Map();
          for (const occurrence of schedule.occurrences || []) {
            const identity = resolveOccurrenceIdentity(occurrence, church.serviceTimeZone || "UTC");
            const startsAt = Date.parse(occurrence?.startsAt || "");
            if (!identity || !Number.isFinite(startsAt) || startsAt <= now().getTime() ||
                identity.serviceDate < localToday || identity.serviceDate > horizon ||
                (periodId && identity.serviceDate.slice(0, 7) !== periodId)) continue;
            const actionSettings = resolveUpcomingServiceReminderAuthorization({ defaults, override, dueAt: "2000-01-01T00:00:00.000Z" });
            const leadDays = actionSettings.leadDays;
            const dueAt = upcomingServiceReminderDueAt({ serviceDate: identity.serviceDate, leadDays,
              localTime: defaults.settings?.localExecutionTime || "09:00", timeZone: church.serviceTimeZone || "UTC" });
            if (!dueAt) continue;
            const authorization = resolveUpcomingServiceReminderAuthorization({ defaults, override, dueAt });
            if (!authorization.eligible || publishedAtMs > Date.parse(dueAt)) continue;
            const logicalGroup = groups.get(identity.logicalOccurrenceId) || { identity, dueAt, occurrences: [], members: new Map() };
            logicalGroup.occurrences.push(occurrence);
            for (const [cellKey, cell] of Object.entries(schedule.assignments?.[occurrence.occurrenceId] || {})) {
              const memberId = typeof cell === "string" ? cell : cell?.primaryMemberId || "";
              if (!memberId) continue;
              const recipient = logicalGroup.members.get(memberId) || new Map();
              const times = recipient.get(cellKey) || [];
              times.push(String(schedule.primaryAssignmentCreatedAt?.[occurrence.occurrenceId]?.[cellKey] || ""));
              recipient.set(cellKey, times);
              logicalGroup.members.set(memberId, recipient);
            }
            groups.set(identity.logicalOccurrenceId, logicalGroup);
          }
          for (const [logicalOccurrenceId, group] of groups) {
            const serviceStart = Math.min(...group.occurrences.map((row) => Date.parse(row.startsAt)).filter(Number.isFinite));
            if (!Number.isFinite(serviceStart) || serviceStart <= now().getTime()) continue;
            const groupAuthorization = resolveUpcomingServiceReminderAuthorization({ defaults, override, dueAt: group.dueAt });
            const sample = group.occurrences.sort((left, right) => Date.parse(left.startsAt) - Date.parse(right.startsAt))[0];
            for (const [memberId, cellTimesByKey] of group.members) {
              let cellKeys = [...cellTimesByKey.keys()].sort();
              if (!cellKeys.length) continue;
              const actionId = createHash("sha256").update(`${currentChurchId}|upcoming_service_reminder|${schedule.scheduleId}|${logicalOccurrenceId}|${memberId}`).digest("hex");
              const existingAction = await getData(collections.teamSchedulingActions, actionId);
              if (Date.parse(group.dueAt) <= now().getTime() && !existingAction) {
                const dueMs = Date.parse(group.dueAt);
                const defaultsChangedAt = Date.parse(defaults.upcomingServiceReminderTimingUpdatedAt || defaults.updatedAt || defaults.createdAt || "");
                const teamChangedAt = Date.parse(override?.upcomingServiceReminderTimingUpdatedAt || override?.updatedAt || override?.createdAt || "");
                const timeZoneChangedAt = Date.parse(church.serviceTimeZoneUpdatedAt ||
                  (church.serviceTimeZoneRevision && church.serviceTimeZoneRevision !== "legacy" ? "" : church.createdAt || ""));
                const timingAuthorizedAtDue = [defaultsChangedAt, teamChangedAt, timeZoneChangedAt]
                  .every((changedAt) => Number.isFinite(changedAt) && changedAt <= dueMs);
                const eligibleCellKeys = cellKeys.filter((key) => cellTimesByKey.get(key)
                  .some((createdAt) => Number.isFinite(Date.parse(createdAt)) && Date.parse(createdAt) <= dueMs));
                const skippedCells = cellKeys.length - eligibleCellKeys.length;
                if (skippedCells) {
                  summary.reminderActionsLateSkipped += skippedCells;
                  logger.info({ event: "scheduling_processor.reminder_assignment_late_skipped", churchId: currentChurchId,
                    teamId: team.teamId, scheduleId: schedule.scheduleId,
                    reason: "assignment_creation_time_missing_or_after_due" });
                }
                cellKeys = eligibleCellKeys;
                if (!timingAuthorizedAtDue || !cellKeys.length || !Number.isFinite(dueMs) ||
                    now().getTime() - dueMs > 72 * 60 * 60 * 1000) {
                  if (timingAuthorizedAtDue && cellKeys.length && Number.isFinite(dueMs)) summary.reminderActionsLateSkipped += 1;
                  continue;
                }
              }
              const existingIntent = existingAction?.reminderIntentId
                ? await getData(collections.notificationIntents, existingAction.reminderIntentId) : null;
              const existingDueMs = Date.parse(existingAction?.dueAt || "");
              const actionWasFuture = Number.isFinite(existingDueMs) && existingDueMs > now().getTime();
              const providerAttempted = Boolean(existingIntent?.providerDispatchClaimedAt ||
                ["sent", "sending", "unknown", "review_required"].includes(existingIntent?.status));
              const timingChangedBeforeSavedDue = Boolean(existingAction && group.dueAt !== existingAction.currentAuthorizedDueAt &&
                reminderTimingChangedBeforeDue({ saved: existingAction, defaults, override, dueAt: existingAction.dueAt }));
              const refreshTiming = Boolean(existingAction && !providerAttempted && (actionWasFuture || timingChangedBeforeSavedDue));
              const effectiveDueAt = existingAction && !refreshTiming ? existingAction.dueAt : group.dueAt;
              const effectiveLeadDays = existingAction && !refreshTiming ? existingAction.leadDays :
                resolveUpcomingServiceReminderAuthorization({ defaults, override, dueAt: group.dueAt }).leadDays;
              const localExecutionTime = defaults.settings?.localExecutionTime || "09:00";
              const action = {
                actionId, churchId: currentChurchId, teamId: team.teamId, cycleId: "",
                periodId: group.identity.serviceDate.slice(0, 7), actionType: "upcoming_service_reminder",
                scheduleId: schedule.scheduleId, recipientId: memberId,
                logicalOccurrenceId, occurrenceId: sample.occurrenceId,
                serviceIds: group.identity.serviceIds, groupId: group.identity.groupId || null,
                serviceDate: group.identity.serviceDate, serviceStartAt: new Date(serviceStart).toISOString(),
                serviceTimeZone: church.serviceTimeZone || "UTC", dueAt: effectiveDueAt,
                leadDays: effectiveLeadDays,
                reminderLocalExecutionTime: refreshTiming || !existingAction ? localExecutionTime :
                  existingAction.reminderLocalExecutionTime || localExecutionTime,
                defaultsRevision: Number(defaults.revision || 0),
                teamOverrideRevision: Number(override?.revision || 0),
                selectedChannels: existingAction ? (existingAction.selectedChannels || { email: true, sms: false }) :
                  { ...groupAuthorization.selectedChannels },
                channelSettingsRevision: Number(existingAction?.channelSettingsRevision ?? groupAuthorization.channelSettingsRevision ?? 0),
                teamChannelSettingsRevision: Number(existingAction?.teamChannelSettingsRevision ?? groupAuthorization.teamChannelSettingsRevision ?? 0),
                automaticSmsAuthorizationRevision: Number(existingAction?.automaticSmsAuthorizationRevision ?? defaults.automaticSmsDeliveryAuthorizationRevision ?? 0),
                deliveryDeadlineAt: upcomingServiceReminderDeliveryDeadlineAt({ dueAt: effectiveDueAt,
                  serviceStartAt: new Date(serviceStart).toISOString() }),
                publicationAt: schedule.publishedAt,
                reminderActivationBoundaryAt: defaults.automaticUpcomingServiceRemindersActivatedAt,
                automationActivationBoundaryAt: defaults.availabilityAutomationActivatedAt,
                emailActivationBoundaryAt: existingAction?.emailActivationBoundaryAt ?? groupAuthorization.emailBoundary ?? "",
                automaticSmsActivationBoundaryAt: existingAction?.automaticSmsActivationBoundaryAt ?? groupAuthorization.smsBoundary ?? "",
                teamReminderMode: override?.automaticUpcomingServiceRemindersMode || "inherit",
                teamActivationBoundaryAt: override?.automaticUpcomingServiceRemindersActivatedAt || defaults.automaticUpcomingServiceRemindersActivatedAt,
                activationBoundaryAt: groupAuthorization.activationBoundaryAt,
                authorizedCellKeys: existingAction && !refreshTiming
                  ? existingAction.authorizedCellKeys || cellKeys : cellKeys,
                initialCoverageByCell: existingAction?.initialCoverageByCell || {},
                followUpCoverageByCell: existingAction?.followUpCoverageByCell || {},
                currentAuthorizedDueAt: group.dueAt,
                scheduleUpdatedAt: schedule.updatedAt || "",
                settingsTimingUpdatedAt: defaults.upcomingServiceReminderTimingUpdatedAt || defaults.updatedAt || defaults.createdAt || "",
                teamSettingsTimingUpdatedAt: override?.upcomingServiceReminderTimingUpdatedAt || override?.updatedAt || override?.createdAt || "",
                timeZoneUpdatedAt: church.serviceTimeZoneUpdatedAt || church.createdAt || "",
              };
              if (dryRun) {
                summary.reminderActionsEligible += 1;
                actions.push({ ...action, existing: Boolean(existingAction), projectedState: existingAction?.state || "pending",
                  why: existingAction ? "Existing durable reminder action retained." : "Eligible reminder action would be prepared." });
                continue;
              }
              const actionRef = firestore.collection(collections.teamSchedulingActions).doc(actionId);
              const writeResult = await firestore.runTransaction(async (transaction) => {
                const [actionSnapshot, scheduleSnapshot, defaultsSnapshot, overrideSnapshot, churchSnapshot] = await Promise.all([
                  transaction.get(actionRef),
                  transaction.get(firestore.collection(collections.teamSchedules).doc(schedule.scheduleId)),
                  transaction.get(firestore.collection(collections.teamSchedulingAutomationSettings).doc(settingsId(currentChurchId))),
                  transaction.get(firestore.collection(collections.teamSchedulingAutomationSettings).doc(settingsId(currentChurchId, team.teamId))),
                  transaction.get(firestore.collection(collections.churches).doc(currentChurchId)),
                ]);
                const latestSchedule = scheduleSnapshot.exists ? scheduleSnapshot.data() : null;
                const latestDefaults = defaultsSnapshot.exists ? defaultsSnapshot.data() : null;
                const latestOverride = overrideSnapshot.exists ? overrideSnapshot.data() : null;
                const latestChurch = churchSnapshot.exists ? churchSnapshot.data() : null;
                if (!latestSchedule || latestSchedule.published !== true || latestSchedule.archivedAt ||
                    latestSchedule.churchId !== currentChurchId || latestSchedule.teamId !== team.teamId ||
                    latestSchedule.publishedAt !== action.publicationAt ||
                    (latestSchedule.updatedAt || "") !== action.scheduleUpdatedAt ||
                    !latestChurch || latestChurch.serviceTimeZone !== church.serviceTimeZone ||
                    (latestChurch.serviceTimeZoneUpdatedAt || latestChurch.createdAt || "") !== action.timeZoneUpdatedAt ||
                    latestDefaults?.automaticUpcomingServiceRemindersActivatedAt !== action.reminderActivationBoundaryAt ||
                    latestDefaults?.availabilityAutomationActivatedAt !== action.automationActivationBoundaryAt ||
                    (action.selectedChannels?.email && latestDefaults?.availabilityEmailDeliveryActivatedAt !== action.emailActivationBoundaryAt) ||
                    (action.selectedChannels?.sms && latestDefaults?.automaticSmsDeliveryActivatedAt !== action.automaticSmsActivationBoundaryAt) ||
                    (latestOverride?.automaticUpcomingServiceRemindersMode || "inherit") !== action.teamReminderMode ||
                    (latestOverride?.automaticUpcomingServiceRemindersActivatedAt || latestDefaults?.automaticUpcomingServiceRemindersActivatedAt) !== action.teamActivationBoundaryAt) return "obsolete";
                const latestAuthorization = resolveUpcomingServiceReminderAuthorization({ defaults: latestDefaults,
                  override: latestOverride, dueAt: action.currentAuthorizedDueAt });
                const latestDueAt = upcomingServiceReminderDueAt({ serviceDate: action.serviceDate,
                  leadDays: latestAuthorization.leadDays,
                  localTime: latestDefaults.settings?.localExecutionTime || "09:00",
                  timeZone: latestChurch.serviceTimeZone || "UTC" });
                if (!latestAuthorization.eligible || !latestDueAt || latestDueAt !== action.currentAuthorizedDueAt ||
                    Number(latestDefaults.revision || 0) !== action.defaultsRevision ||
                    Number(latestOverride?.revision || 0) !== action.teamOverrideRevision) return "obsolete";
                if (actionSnapshot.exists) {
                  const saved = actionSnapshot.data();
                  if (!["pending", "retryable_failure"].includes(saved.state) || saved.enabled !== true) return "retained";
                  const savedDueMs = Date.parse(saved.dueAt || "");
                  const dueIsFuture = Number.isFinite(savedDueMs) && savedDueMs > now().getTime();
                  const intentRef = saved.reminderIntentId
                    ? firestore.collection(collections.notificationIntents).doc(saved.reminderIntentId) : null;
                  const intentSnapshot = intentRef ? await transaction.get(intentRef) : null;
                  const savedIntent = intentSnapshot?.exists ? intentSnapshot.data() : null;
                  const providerWasAttempted = Boolean(savedIntent?.providerDispatchClaimedAt ||
                    ["sent", "sending", "unknown", "review_required"].includes(savedIntent?.status));
                  const timingChangedBeforeSavedDue = action.currentAuthorizedDueAt !== saved.currentAuthorizedDueAt &&
                    reminderTimingChangedBeforeDue({ saved, defaults: latestDefaults, override: latestOverride,
                      dueAt: saved.dueAt });
                  const refreshSavedTiming = !providerWasAttempted && (dueIsFuture || timingChangedBeforeSavedDue);
                  if (refreshSavedTiming && Date.parse(latestDueAt) <= now().getTime()) {
                    const timestamp = now().toISOString();
                    transaction.set(actionRef, { state: "skipped", enabled: false, nextAttemptAt: null,
                      claimToken: null, claimOwner: null, claimedAt: null, claimExpiresAt: null,
                      lastError: "A reminder timing change moved this future due time into the past; automatic catch-up is not authorized.",
                      result: { lifecycle: "upcoming_service_reminder_suppressed", reason: "timing_change_moved_due_into_past" },
                      updatedAt: timestamp }, { merge: true });
                    if (intentRef && savedIntent && !providerWasAttempted) transaction.set(intentRef, {
                      status: "suppressed", suppressionReason: "timing_change_moved_due_into_past",
                      failureClassification: "timing_change_moved_due_into_past",
                      reviewReason: null, updatedAt: timestamp,
                    }, { merge: true });
                    return "timing-change-skipped";
                  }
                  const sameOccurrence = saved.logicalOccurrenceId === action.logicalOccurrenceId &&
                    JSON.stringify(saved.serviceIds || []) === JSON.stringify(action.serviceIds || []) &&
                    (saved.groupId || null) === (action.groupId || null);
                  const refreshedDueAt = refreshSavedTiming ? latestDueAt : saved.dueAt;
                  const refreshedDeadline = upcomingServiceReminderDeliveryDeadlineAt({ dueAt: refreshedDueAt,
                    serviceStartAt: action.serviceStartAt });
                  const schedulingMetadata = refreshSavedTiming ? {
                    dueAt: refreshedDueAt,
                    nextAttemptAt: saved.state === "retryable_failure" ? refreshedDueAt : null,
                    leadDays: latestAuthorization.leadDays,
                    reminderLocalExecutionTime: latestDefaults.settings?.localExecutionTime || "09:00",
                    defaultsRevision: Number(latestDefaults.revision || 0),
                    teamOverrideRevision: Number(latestOverride?.revision || 0),
                    deliveryDeadlineAt: refreshedDeadline,
                    selectedChannels: action.selectedChannels,
                    channelSettingsRevision: action.channelSettingsRevision,
                    teamChannelSettingsRevision: action.teamChannelSettingsRevision,
                    automaticSmsActivationBoundaryAt: action.automaticSmsActivationBoundaryAt,
                    automaticSmsAuthorizationRevision: action.automaticSmsAuthorizationRevision,
                    emailActivationBoundaryAt: action.emailActivationBoundaryAt,
                  } : {};
                  transaction.set(actionRef, { ...schedulingMetadata, ...(refreshSavedTiming ? {
                    authorizedCellKeys: action.authorizedCellKeys,
                    publicationAt: action.publicationAt,
                    serviceIds: action.serviceIds,
                    groupId: action.groupId,
                    serviceDate: action.serviceDate,
                  } : {}), ...(dueIsFuture || sameOccurrence ? {
                    occurrenceId: action.occurrenceId,
                    serviceStartAt: action.serviceStartAt,
                    reminderActivationBoundaryAt: action.reminderActivationBoundaryAt,
                    automationActivationBoundaryAt: action.automationActivationBoundaryAt,
                    emailActivationBoundaryAt: action.emailActivationBoundaryAt,
                    teamReminderMode: action.teamReminderMode,
                    teamActivationBoundaryAt: action.teamActivationBoundaryAt,
                    activationBoundaryAt: action.activationBoundaryAt,
                  } : {}),
                    serviceTimeZone: church.serviceTimeZone || "UTC",
                  selectedChannels: action.selectedChannels,
                  channelSettingsRevision: action.channelSettingsRevision,
                  teamChannelSettingsRevision: action.teamChannelSettingsRevision,
                  automaticSmsActivationBoundaryAt: action.automaticSmsActivationBoundaryAt,
                  automaticSmsAuthorizationRevision: action.automaticSmsAuthorizationRevision,
                  emailActivationBoundaryAt: action.emailActivationBoundaryAt,
                    ...(refreshSavedTiming ? { currentAuthorizedDueAt: action.currentAuthorizedDueAt,
                      scheduleUpdatedAt: action.scheduleUpdatedAt,
                      settingsTimingUpdatedAt: action.settingsTimingUpdatedAt,
                      teamSettingsTimingUpdatedAt: action.teamSettingsTimingUpdatedAt,
                      timeZoneUpdatedAt: action.timeZoneUpdatedAt } : {}),
                    updatedAt: now().toISOString() }, { merge: true });
                  return "refreshed";
                }
                transaction.create(actionRef, { ...action, state: "pending", enabled: true,
                  attemptCount: 0, result: null, lastError: null, createdByAutomation: true,
                  createdAt: now().toISOString(), updatedAt: now().toISOString() });
                return "created";
              });
              if (["created", "refreshed"].includes(writeResult)) summary.reminderActionsPrepared += 1;
              if (writeResult === "timing-change-skipped") {
                summary.reminderActionsLateSkipped += 1;
                logger.info({ event: "scheduling_processor.reminder_timing_change_late_skipped", churchId: currentChurchId,
                  teamId: team.teamId, scheduleId: schedule.scheduleId, reason: "timing_change_moved_due_into_past" });
              }
              if (writeResult !== "obsolete") actions.push({ ...action, existing: writeResult !== "created",
                projectedState: writeResult === "timing-change-skipped" ? "skipped" :
                  writeResult === "obsolete" ? "obsolete" : "pending",
                why: writeResult === "timing-change-skipped" ? "A settings change moved a future reminder into the past, so automatic catch-up was withheld." :
                  writeResult === "obsolete" ? "Authorization or publication changed during discovery." :
                  writeResult === "created" ? "Durable reminder action prepared." : "Existing queued reminder retained or refreshed." });
            }
          }
        }
        if (!dryRun && schedulePage.length === schedulePageLimit && lastScheduleCursor) {
          const after = await schedulesQuery.startAfter(lastScheduleCursor.endDate, lastScheduleCursor.startDate,
            lastScheduleCursor.scheduleId).limit(1).get();
          await saveState(scheduleCursorId, scheduleState, after.empty ? null : lastScheduleCursor);
          if (!after.empty) {
            summary.reminderDiscoveryIncomplete = true;
            summary.reminderSchedulePagesDeferred += 1;
          }
        } else if (!dryRun && schedulePage.length < schedulePageLimit && scheduleState.cursor) {
          await saveState(scheduleCursorId, scheduleState, null);
        }
      }
      if (!dryRun && !teamId && teamPage.length === limits.teamsPerChurch && lastTeamId) {
        const after = await teamsQuery.startAfter(lastTeamId).limit(1).get();
        await saveState(teamStateId, teamState, after.empty ? null : lastTeamId);
        if (!after.empty) {
          summary.reminderDiscoveryIncomplete = true;
          summary.reminderTeamPagesDeferred += 1;
        }
      } else if (!dryRun && !teamId && teamPage.length < limits.teamsPerChurch && teamState.cursor) {
        await saveState(teamStateId, teamState, null);
      }
      lastChurchId = currentChurchId;
    }
    if (!scoped && lastChurchId && !dryRun) await saveState(defaultsStateId, defaultsState, lastChurchId);
    return { summary, actions };
  };

  const processDueActions = async ({ candidates, runId, mode, maxActions, signal, startedAt,
    smsRunContext = null, manualEmailRunBudget = null, stopAt = Number.POSITIVE_INFINITY }) => {
    const counts = { claimed: 0, completed: 0, skipped: 0, retryableFailures: 0, reviewRequired: 0, staleClaims: 0, expiredClaimsRecovered: 0, waitingForDelivery: 0 };
    if (mode === "dry-run") return counts;
    for (const candidate of candidates) {
      if (signal?.aborted || now().getTime() >= stopAt || now().getTime() - startedAt >= limits.budgetMs) break;
      if (counts.claimed >= maxActions) break;
      if (candidate.actionType === "manual_schedule_assignment_email" &&
          manualEmailRunBudget && manualEmailRunBudget.consumed >= manualEmailRunBudget.limit) continue;
      if (["leader_summary", "draft_ready_notification"].includes(candidate.actionType) && mode !== "live") continue;
      if (["availability_email_delivery", "availability_follow_up"].includes(candidate.actionType) && mode !== "live") {
        const [defaults, override] = await Promise.all([
          getData(collections.teamSchedulingAutomationSettings, settingsId(candidate.churchId)),
          getData(collections.teamSchedulingAutomationSettings, settingsId(candidate.churchId, candidate.teamId)),
        ]);
        const purpose = candidate.actionType === "availability_follow_up" ? "availability_follow_up" : "availability_request";
        if (!availabilityChannels(defaults, override, purpose).sms) continue;
      }
      const runClaimToken = randomUUID();
      const action = await claimAction({ candidate, runId, claimToken: runClaimToken, scope: candidate.scope });
      if (!action) continue;
      if (action.manualReviewRequired) {
        await recoverExpiredManualScheduleEmailIntents(action.actionId);
        counts.reviewRequired += 1;
        continue;
      }
      if (action.exhausted) {
        counts.reviewRequired += 1;
        continue;
      }
      counts.claimed += 1;
      if (candidate.state === "claimed" && Date.parse(candidate.claimExpiresAt || "") <= now().getTime()) {
        counts.expiredClaimsRecovered += 1;
      }
      let heartbeatLost = false;
      let heartbeatInFlight = Promise.resolve();
      const heartbeatTimer = setInterval(() => {
        heartbeatInFlight = heartbeatInFlight.then(async () => {
          if (!heartbeatLost && !await renewClaim({ action, claimToken: runClaimToken })) heartbeatLost = true;
        }).catch(() => { heartbeatLost = true; });
      }, Math.max(1000, Math.floor(limits.claimLeaseMs / 3)));
      heartbeatTimer.unref?.();
      try {
        if (!await renewClaim({ action, claimToken: runClaimToken })) {
          heartbeatLost = true;
          counts.staleClaims += 1;
          continue;
        }
        const current = await revalidate(action);
        if (heartbeatLost) {
          counts.staleClaims += 1;
          continue;
        }
        if (!current.eligible) {
          if (action.actionType === "prepare_schedule_draft") {
            const isDisabled = /disabled/i.test(current.reason || "");
            const finalized = await finalizeAction({ action, claimToken: runClaimToken,
              state: isDisabled ? "pending" : "review_required", enabledOverride: false,
              error: current.reason, result: { lifecycle: isDisabled ? "waiting_for_preparation_enablement" : "preparation_review_required",
                reason: current.reason || "preparation_not_eligible" }, releaseAttempt: isDisabled });
            if (finalized && isDisabled) counts.waitingForDelivery += 1;
            else if (finalized) counts.reviewRequired += 1;
            else counts.staleClaims += 1;
            continue;
          }
          if (["availability_email_delivery", "availability_follow_up", "leader_summary", "draft_ready_notification", "availability_request"].includes(action.actionType) &&
              /disabled/i.test(current.reason || "")) {
            const finalized = await finalizeAction({ action, claimToken: runClaimToken, state: "pending", enabledOverride: false,
              error: current.reason, result: { lifecycle: "email_delivery_blocked", reason: current.reason }, releaseAttempt: true });
            if (finalized) counts.waitingForDelivery += 1;
            else counts.staleClaims += 1;
            continue;
          }
          if (["availability_email_delivery", "availability_follow_up", "leader_summary", "draft_ready_notification"].includes(action.actionType) &&
              /catch-up authorization/i.test(current.reason || "")) {
            const finalized = await finalizeAction({ action, claimToken: runClaimToken, state: "review_required",
              enabledOverride: false, error: current.reason,
              result: { lifecycle: "waiting_for_catch_up_authorization", reason: "catch_up_authorization_required" } });
            if (finalized) counts.reviewRequired += 1;
            else counts.staleClaims += 1;
            continue;
          }
          const finalized = await finalizeAction({ action, claimToken: runClaimToken, state: "skipped", error: current.reason,
            result: { reason: current.reason } });
          if (finalized) counts.skipped += 1;
          else counts.staleClaims += 1;
          continue;
        }
        if (action.actionType === "prepare_schedule_draft") {
          if (!await renewClaim({ action, claimToken: runClaimToken })) {
            heartbeatLost = true;
            counts.staleClaims += 1;
            continue;
          }
          const prepared = await prepareScheduleDraft({
            churchId: action.churchId,
            teamId: action.teamId,
            cycle: current.cycle,
            action,
            claimToken: runClaimToken,
            now,
          });
          if (heartbeatLost) {
            counts.staleClaims += 1;
            continue;
          }
          const state = prepared?.reviewRequired ? "review_required" : prepared?.skipped ? "skipped" : "completed";
          const emailBoundary = Date.parse(current.defaults?.availabilityEmailDeliveryActivatedAt || "");
          const preparationDueAt = Date.parse(action.dueAt || "");
          const canNotifyAutomatically = state === "completed" && Boolean(prepared?.scheduleId) && mode === "live" &&
            current.defaults?.availabilityEmailDeliveryEnabled === true && automaticEmailDeliveryEnabled &&
            emailDeliveryConfigured && Number.isFinite(emailBoundary) && preparationDueAt >= emailBoundary;
          const notificationAuthorization = canNotifyAutomatically ? {
            kind: "automatic", authorizedAt: now().toISOString(),
            activationBoundaryAt: current.defaults.availabilityEmailDeliveryActivatedAt, authorizedBy: null,
          } : null;
          const finalized = await finalizeAction({ action, claimToken: runClaimToken, state,
            enabledOverride: false, error: prepared?.reason || null,
            result: { lifecycle: prepared?.reviewRequired ? "draft_preparation_review_required" :
              prepared?.skipped ? "draft_preparation_skipped" : "draft_prepared", ...prepared },
            enableDraftReadyNotification: canNotifyAutomatically,
            draftReadyNotificationAuthorization: notificationAuthorization });
          if (finalized && prepared?.reviewRequired) counts.reviewRequired += 1;
          else if (finalized && prepared?.skipped) counts.skipped += 1;
          else if (finalized) counts.completed += 1;
          else counts.staleClaims += 1;
          logger.info({ event: "scheduling_processor.draft_preparation", runId, operationMode: mode,
            churchId: action.churchId, teamId: action.teamId, periodId: action.periodId,
            cycleId: action.cycleId, actionId: action.actionId, lifecycle: state,
            scheduleId: prepared?.scheduleId || null,
            serviceOccurrencesConsidered: Number(prepared?.serviceOccurrencesConsidered || 0),
            requiredPositions: Number(prepared?.requiredPositions || 0),
            preservedAssignments: Number(prepared?.preservedAssignments || 0),
            generatedAssignments: Number(prepared?.generatedAssignments || 0),
            unfilledPositions: Number(prepared?.unfilledPositions || 0) });
          continue;
        }
        if (action.actionType !== "availability_request") {
          if (action.actionType === "manual_schedule_assignment_email") {
            if (mode !== "live") {
              const finalized = await finalizeAction({ action, claimToken: runClaimToken, state: "pending",
                enabledOverride: true, error: "Manual email waits for an explicitly live processor run.",
                result: { ...(action.result || {}), lifecycle: "manual_schedule_email_waiting_for_live_run" },
                releaseAttempt: true });
              if (finalized) counts.waitingForDelivery += 1;
              else counts.staleClaims += 1;
              continue;
            }
            if (!await renewClaim({ action, claimToken: runClaimToken })) {
              heartbeatLost = true;
              counts.staleClaims += 1;
              continue;
            }
            const delivery = await deliverManualScheduleEmailOperation({
              churchId: action.churchId,
              teamId: action.teamId,
              action,
              claimToken: runClaimToken,
              runId,
              now,
              maxRecipients: manualEmailRunBudget
                ? Math.max(0, manualEmailRunBudget.limit - manualEmailRunBudget.consumed)
                : SCHEDULING_PROCESSOR_LIMITS.manualScheduleEmailsPerRun,
            });
            if (manualEmailRunBudget) {
              manualEmailRunBudget.consumed = Math.min(manualEmailRunBudget.limit,
                manualEmailRunBudget.consumed + Math.max(0, Number(delivery?.processedRecipientCount || 0)));
            }
            if (heartbeatLost) {
              counts.staleClaims += 1;
              continue;
            }
            const pending = !delivery?.completed && !delivery?.reviewRequired;
            const state = delivery?.reviewRequired ? "review_required" : delivery?.completed ? "completed"
              : delivery?.retryAt ? "retryable_failure" : "pending";
            const finalized = await finalizeAction({
              action,
              claimToken: runClaimToken,
              state,
              enabledOverride: pending,
              error: delivery?.reason || null,
              result: {
                lifecycle: delivery?.lifecycle || (delivery?.completed ? "manual_schedule_email_complete" :
                  delivery?.reviewRequired ? "manual_schedule_email_review_required" : "manual_schedule_email_pending"),
                progress: delivery?.progress || action.result?.progress || {},
                suppressedRecipients: delivery?.suppressedRecipients || action.result?.suppressedRecipients || [],
                alreadyCoveredRecipientIds: delivery?.alreadyCoveredRecipientIds || action.result?.alreadyCoveredRecipientIds || [],
                recipientOutcomes: delivery?.recipientOutcomes || action.result?.recipientOutcomes || [],
                acceptedCount: Number(delivery?.acceptedCount || 0),
                pendingCount: Number(delivery?.pendingCount || 0),
                failedCount: Number(delivery?.failedCount || 0),
                suppressedCount: Number(delivery?.suppressedCount || 0),
                intentCount: Number(delivery?.intentCount || action.selectedRecipientCount || 0),
                processedRecipientCount: Number(delivery?.processedRecipientCount || 0),
                recipientRevalidations: Number(delivery?.recipientRevalidations || 0),
                intentOutcomeReads: Number(delivery?.intentOutcomeReads || 0),
                coverageRowsRead: Number(delivery?.coverageRowsRead || 0),
              },
              retryAt: delivery?.retryAt || null,
              releaseAttempt: Boolean(delivery?.releaseAttempt || pending),
            });
            if (!finalized) counts.staleClaims += 1;
            else if (delivery?.reviewRequired) counts.reviewRequired += 1;
            else if (delivery?.completed) counts.completed += 1;
            else if (delivery?.retryAt) counts.retryableFailures += 1;
            else counts.waitingForDelivery += 1;
            logger.info({ event: "scheduling_processor.manual_schedule_email", runId,
              churchId: action.churchId, scheduleId: action.scheduleId, actionId: action.actionId,
              processedRecipients: Number(delivery?.processedRecipientCount || 0),
              recipientRevalidations: Number(delivery?.recipientRevalidations || 0),
              intentOutcomeReads: Number(delivery?.intentOutcomeReads || 0),
              coverageRowsRead: Number(delivery?.coverageRowsRead || 0),
              runBudgetLimit: manualEmailRunBudget?.limit || SCHEDULING_PROCESSOR_LIMITS.manualScheduleEmailsPerRun,
              runBudgetConsumed: manualEmailRunBudget?.consumed || 0,
              state, retryAt: delivery?.retryAt || null });
            continue;
          }
          if (action.actionType === "published_schedule_assignment_notification") {
            if (!await renewClaim({ action, claimToken: runClaimToken })) {
              heartbeatLost = true;
              counts.staleClaims += 1;
              continue;
            }
            const delivery = await deliverPublishedScheduleNotification({
              churchId: action.churchId,
              teamId: action.teamId,
              action,
              claimToken: runClaimToken,
              mode,
              runId,
              now,
              smsRunContext,
            });
            if (heartbeatLost) {
              counts.staleClaims += 1;
              continue;
            }
            const complete = Boolean(delivery?.completed);
            const preparedOnly = Boolean(delivery?.preparedOnly);
            const pending = Boolean(delivery?.blocked || delivery?.retryAt || preparedOnly);
            const state = delivery?.reviewRequired ? "review_required" : delivery?.skipped ? "skipped" :
              complete ? "completed" : delivery?.retryAt ? "retryable_failure" : "pending";
            const finalized = await finalizeAction({ action, claimToken: runClaimToken, state,
              enabledOverride: pending || state === "retryable_failure",
              error: delivery?.reason || null,
              result: { lifecycle: delivery?.lifecycle || (preparedOnly ? "published_schedule_notifications_prepared" :
                delivery?.reviewRequired ? "published_schedule_notification_review_required" :
                  complete ? "published_schedule_notifications_complete" : "published_schedule_notifications_pending"),
                emailSelected: delivery?.emailSelected === true,
                smsSelected: delivery?.smsSelected === true,
                emailCompleted: delivery?.emailCompleted === true,
                smsCompleted: delivery?.smsCompleted === true,
                emailLifecycle: String(delivery?.emailLifecycle || "published_schedule_email_unavailable").slice(0, 100),
                smsLifecycle: String(delivery?.smsLifecycle || "published_schedule_sms_unavailable").slice(0, 100),
                emailReviewRequired: delivery?.emailReviewRequired === true,
                smsReviewRequired: delivery?.smsReviewRequired === true,
                reviewRequiredChannels: Array.isArray(delivery?.reviewRequiredChannels)
                  ? delivery.reviewRequiredChannels.filter((channel) => ["email", "sms"].includes(channel)).slice(0, 2) : [],
                emailAcceptedCount: Number(delivery?.emailAcceptedCount ?? delivery?.acceptedCount ?? 0),
                emailPendingCount: Number(delivery?.emailPendingCount ?? delivery?.pendingCount ?? 0),
                emailFailedCount: Number(delivery?.emailFailedCount ?? delivery?.failedCount ?? 0),
                emailUncertainCount: Number(delivery?.emailUncertainCount ?? delivery?.uncertainCount ?? 0),
                emailSuppressedCount: Number(delivery?.emailSuppressedCount ?? delivery?.suppressedCount ?? 0),
                recipientCount: Number(delivery?.recipientCount || 0),
                emailEligibleCount: Number(delivery?.emailEligibleCount || 0),
                acceptedCount: Number(delivery?.acceptedCount || 0),
                noEmailContactCount: Number(delivery?.noEmailContactCount || 0),
                preferenceSkippedCount: Number(delivery?.preferenceSkippedCount || 0),
                suppressedCount: Number(delivery?.suppressedCount || 0),
                failedCount: Number(delivery?.failedCount || 0),
                pendingCount: Number(delivery?.pendingCount || 0),
                retryableFailureCount: Number(delivery?.retryableFailureCount || 0),
                uncertainCount: Number(delivery?.uncertainCount || 0),
                intentCount: Number(delivery?.intentCount || 0),
                smsRecipientCount: Number(delivery?.smsRecipientCount || 0),
                smsEligibleCount: Number(delivery?.smsEligibleCount || 0),
                smsPreparedCount: Number(delivery?.smsPreparedCount || 0),
                smsPendingCount: Number(delivery?.smsPendingCount ?? delivery?.smsQueuedCount ?? 0),
                smsQueuedCount: Number(delivery?.smsQueuedCount || 0),
                smsAcceptedCount: Number(delivery?.smsAcceptedCount || 0),
                smsAcceptedSegmentCount: Number(delivery?.smsAcceptedSegmentCount || 0),
                smsDeliveredCount: Number(delivery?.smsDeliveredCount || 0),
                smsFailedCount: Number(delivery?.smsFailedCount || 0),
                smsRetryableFailureCount: Number(delivery?.smsRetryableFailureCount || 0),
                smsUncertainCount: Number(delivery?.smsUncertainCount || 0),
                smsUncertainSegmentCount: Number(delivery?.smsUncertainSegmentCount || 0),
                smsExcludedCount: Number(delivery?.smsExcludedCount || 0),
                smsMissingConsentCount: Number(delivery?.smsMissingConsentCount || 0),
                smsOptedOutCount: Number(delivery?.smsOptedOutCount || 0),
                smsNoMobileCount: Number(delivery?.smsNoMobileCount || 0),
                smsSharedNumberCount: Number(delivery?.smsSharedNumberCount || 0),
                smsSegmentCount: Number(delivery?.smsSegmentCount || 0),
                smsReviewRequiredCount: Number(delivery?.smsReviewRequiredCount || 0),
                smsFailureReasons: Array.isArray(delivery?.smsFailureReasons)
                  ? delivery.smsFailureReasons.slice(0, 5).map((reason) => String(reason || "").slice(0, 240)) : [],
                ...(delivery?.reason ? { reason: delivery.reason } : {}) },
              retryAt: delivery?.retryAt || (pending ? now().toISOString() : null),
              releaseAttempt: delivery?.workDeferred === true,
            });
            if (!finalized) counts.staleClaims += 1;
            else if (delivery?.reviewRequired) counts.reviewRequired += 1;
            else if (delivery?.skipped) counts.skipped += 1;
            else if (complete) counts.completed += 1;
            else if (delivery?.retryAt) counts.retryableFailures += 1;
            else counts.waitingForDelivery += 1;
            continue;
          }
          if (action.actionType === "assignment_confirmation_follow_up") {
            if (!await renewClaim({ action, claimToken: runClaimToken })) {
              heartbeatLost = true;
              counts.staleClaims += 1;
              continue;
            }
            const delivery = await deliverAssignmentConfirmationFollowUp({
              churchId: action.churchId,
              teamId: action.teamId,
              action,
              claimToken: runClaimToken,
              mode,
              runId,
              now,
              smsRunContext,
            });
            if (heartbeatLost) {
              counts.staleClaims += 1;
              continue;
            }
            const complete = Boolean(delivery?.completed);
            const preparedOnly = Boolean(delivery?.preparedOnly);
            const pending = Boolean(delivery?.blocked || delivery?.retryAt || preparedOnly);
            const state = delivery?.reviewRequired ? "review_required" : delivery?.skipped ? "skipped" :
              complete ? "completed" : delivery?.retryAt ? "retryable_failure" : "pending";
            const result = {
              lifecycle: delivery?.lifecycle || (preparedOnly ? "assignment_confirmation_follow_up_prepared" :
                delivery?.reviewRequired ? "assignment_confirmation_follow_up_review_required" :
                  complete ? "assignment_confirmation_follow_up_complete" :
                    delivery?.skipped ? "assignment_confirmation_follow_up_suppressed" : "assignment_confirmation_follow_up_pending"),
              recipientCount: Number(delivery?.recipientCount || 0),
              assignmentCount: Number(delivery?.assignmentCount || 0),
              unansweredRecipientCount: Number(delivery?.unansweredRecipientCount || 0),
              unansweredAssignmentCount: Number(delivery?.unansweredAssignmentCount || 0),
              acceptedCount: Number(delivery?.acceptedCount || 0),
              acceptedAssignmentCount: Number(delivery?.acceptedAssignmentCount || 0),
              suppressedAssignmentCount: Number(delivery?.suppressedAssignmentCount || 0),
              failedCount: Number(delivery?.failedCount || 0),
              uncertainCount: Number(delivery?.uncertainCount || 0),
              retryableFailureCount: Number(delivery?.retryableFailureCount || 0),
              emailAcceptedCount: Number(delivery?.emailAcceptedCount || 0),
              emailPendingCount: Number(delivery?.emailPendingCount || 0),
              emailFailedCount: Number(delivery?.emailFailedCount || 0),
              emailRetryableFailureCount: Number(delivery?.emailRetryableFailureCount || 0),
              emailUncertainCount: Number(delivery?.emailUncertainCount || 0),
              emailReviewRequiredCount: Number(delivery?.emailReviewRequiredCount || 0),
              ...smsDeliveryResultFields(delivery),
              ...(delivery?.reason ? { reason: delivery.reason } : {}),
            };
            const finalized = await finalizeAction({ action, claimToken: runClaimToken, state,
              enabledOverride: pending || state === "retryable_failure",
              error: delivery?.reason || null,
              result,
              retryAt: delivery?.retryAt || (pending ? now().toISOString() : null),
              releaseAttempt: pending,
            });
            if (!finalized) counts.staleClaims += 1;
            else if (delivery?.reviewRequired) counts.reviewRequired += 1;
            else if (delivery?.skipped) counts.skipped += 1;
            else if (complete) counts.completed += 1;
            else if (delivery?.retryAt) counts.retryableFailures += 1;
            else counts.waitingForDelivery += 1;
            continue;
          }
          if (action.actionType === "upcoming_service_reminder") {
            if (!await renewClaim({ action, claimToken: runClaimToken })) {
              heartbeatLost = true;
              counts.staleClaims += 1;
              continue;
            }
            const delivery = await deliverUpcomingServiceReminder({
              churchId: action.churchId,
              teamId: action.teamId,
              action,
              claimToken: runClaimToken,
              mode,
              runId,
              now,
              smsRunContext,
            });
            if (heartbeatLost) {
              counts.staleClaims += 1;
              continue;
            }
            const complete = Boolean(delivery?.completed);
            const preparedOnly = Boolean(delivery?.preparedOnly);
            const pending = Boolean(delivery?.blocked || delivery?.retryAt || preparedOnly);
            const state = delivery?.reviewRequired ? "review_required" : delivery?.skipped ? "skipped" :
              complete ? "completed" : delivery?.retryAt ? "retryable_failure" : "pending";
            const result = {
              lifecycle: delivery?.lifecycle || (preparedOnly ? "upcoming_service_reminder_prepared" :
                delivery?.reviewRequired ? "upcoming_service_reminder_review_required" :
                  complete ? "upcoming_service_reminder_complete" :
                    delivery?.skipped ? "upcoming_service_reminder_suppressed" : "upcoming_service_reminder_pending"),
              messageCount: Number(delivery?.acceptedCount || 0),
              recipientCount: Number(delivery?.recipientCount || 0),
              assignmentCount: Number(delivery?.assignmentCount || 0),
              acceptedAssignmentCount: Number(delivery?.acceptedAssignmentCount || 0),
              suppressedAssignmentCount: Number(delivery?.suppressedAssignmentCount || 0),
              failedCount: Number(delivery?.failedCount || 0),
              uncertainCount: Number(delivery?.uncertainCount || 0),
              retryableFailureCount: Number(delivery?.retryableFailureCount || 0),
              emailAcceptedCount: Number(delivery?.emailAcceptedCount || 0),
              emailPendingCount: Number(delivery?.emailPendingCount || 0),
              emailFailedCount: Number(delivery?.emailFailedCount || 0),
              emailRetryableFailureCount: Number(delivery?.emailRetryableFailureCount || 0),
              emailUncertainCount: Number(delivery?.emailUncertainCount || 0),
              emailReviewRequiredCount: Number(delivery?.emailReviewRequiredCount || 0),
              ...smsDeliveryResultFields(delivery),
              ...(delivery?.reason ? { reason: delivery.reason } : {}),
            };
            const finalized = await finalizeAction({ action, claimToken: runClaimToken, state,
              enabledOverride: pending || state === "retryable_failure",
              error: delivery?.reason || null, result,
              retryAt: delivery?.retryAt || (pending && !preparedOnly ? now().toISOString() : null),
              releaseAttempt: pending,
            });
            if (!finalized) counts.staleClaims += 1;
            else if (delivery?.reviewRequired) counts.reviewRequired += 1;
            else if (delivery?.skipped) counts.skipped += 1;
            else if (complete) counts.completed += 1;
            else if (delivery?.retryAt) counts.retryableFailures += 1;
            else counts.waitingForDelivery += 1;
            continue;
          }
          if (action.actionType === "draft_ready_notification") {
            if (mode !== "live") continue;
            if (!await renewClaim({ action, claimToken: runClaimToken })) {
              heartbeatLost = true;
              counts.staleClaims += 1;
              continue;
            }
            const delivery = await deliverDraftReadyNotification({
              churchId: action.churchId,
              teamId: action.teamId,
              cycle: current.cycle,
              action,
              claimToken: runClaimToken,
              preparationResult: current.prepareAction?.result,
              runId,
              now,
            });
            if (heartbeatLost) {
              counts.staleClaims += 1;
              continue;
            }
            const complete = Boolean(delivery?.completed);
            const finalized = await finalizeAction({ action, claimToken: runClaimToken,
              state: delivery?.blocked ? "pending" : (delivery?.reviewRequired || delivery?.catchUpRequired) ? "review_required" : delivery?.skipped ? "skipped"
                : complete ? "completed" : delivery?.retryAt ? "retryable_failure" : "pending",
              enabledOverride: delivery?.blocked || delivery?.reviewRequired || delivery?.catchUpRequired ? false : !complete,
              error: delivery?.reason || null,
              result: { lifecycle: "draft_ready_notification", ...delivery },
              retryAt: delivery?.retryAt || null,
              releaseAttempt: Boolean(delivery?.retryAt || delivery?.blocked),
            });
            if (finalized && delivery?.skipped) counts.skipped += 1;
            else if (finalized && complete) counts.completed += 1;
            else if (finalized && (delivery?.reviewRequired || delivery?.catchUpRequired)) counts.reviewRequired += 1;
            else if (finalized) counts.waitingForDelivery += 1;
            else counts.staleClaims += 1;
            continue;
          }
          if (["availability_email_delivery", "availability_follow_up", "leader_summary"].includes(action.actionType)) {
            if (!await renewClaim({ action, claimToken: runClaimToken })) {
              heartbeatLost = true;
              counts.staleClaims += 1;
              continue;
            }
            let formId = action.relatedFormId || current.cycle.availabilityFormIds?.[0] || "";
            if (!formId) {
              const requestAction = await getData(collections.teamSchedulingActions,
                schedulingActionIdFor(action.cycleId, "availability_request"));
              formId = requestAction?.relatedFormId || "";
            }
            if (!formId) {
              const finalized = await finalizeAction({ action, claimToken: runClaimToken, state: "review_required",
                error: "The availability form dependency is missing; leader review is required.",
                result: { lifecycle: "form_dependency_missing" }, enabledOverride: false });
              if (finalized) counts.reviewRequired += 1;
              else counts.staleClaims += 1;
              continue;
            }
            const purpose = action.actionType === "availability_email_delivery" ? "availability_request" : action.actionType;
            const emailSelected = action.actionType === "leader_summary" || current.selectedChannels?.email === true;
            const smsSelected = action.actionType !== "leader_summary" && current.selectedChannels?.sms === true;
            let emailDelivery;
            if (!emailSelected) emailDelivery = { completed: true, skipped: true, neutral: true };
            else if (mode !== "live") emailDelivery = { completed: false, blocked: true, executeDeferred: true,
              reason: "The existing execute-mode email contract defers provider delivery until a live run." };
            else {
              try {
                emailDelivery = await deliverAvailabilityEmails({ churchId: action.churchId, teamId: action.teamId,
                  cycle: current.cycle, formId, purpose, action, now,
                  operationId: `scheduling-${purpose}-${action.cycleId}`, runId });
              } catch (error) {
                emailDelivery = { completed: false, blocked: true,
                  retryAt: new Date(now().getTime() + 30_000).toISOString(),
                  reason: error?.message || "Availability email delivery could not be completed." };
              }
            }
            let smsDelivery = { completed: true, skipped: true, neutral: true };
            if (smsSelected) {
              if (!await renewClaim({ action, claimToken: runClaimToken })) {
                heartbeatLost = true;
                counts.staleClaims += 1;
                continue;
              }
              smsDelivery = await deliverAvailabilitySms({ churchId: action.churchId, teamId: action.teamId,
                cycle: current.cycle, formId, purpose, action, claimToken: runClaimToken,
                mode, runId, now, smsRunContext });
            }
            if (heartbeatLost) {
              counts.staleClaims += 1;
              continue;
            }
            const selected = [emailSelected ? emailDelivery : null, smsSelected ? smsDelivery : null].filter(Boolean);
            const pending = selected.some((delivery) => !delivery.completed &&
              !delivery.reviewRequired && !delivery.catchUpRequired);
            const reviewRequired = selected.some((delivery) => delivery.reviewRequired === true);
            const retryAtValues = selected.map((delivery) => Date.parse(delivery.retryAt || "")).filter(Number.isFinite);
            const retryAt = retryAtValues.length ? new Date(Math.min(...retryAtValues)).toISOString() : null;
            const allSkipped = selected.length > 0 && selected.every((delivery) => delivery.skipped === true || delivery.neutral === true);
            const completed = !pending && !reviewRequired;
            const emailLifecycle = emailDelivery.lifecycle ||
              (Number(emailDelivery.responseMetadataReviewCount || 0) > 0 ? "response_metadata_review_required"
                : Number(emailDelivery.initialNotificationUncertainCount || 0) > 0 ? "initial_notification_uncertain"
                  : emailDelivery.reviewRequired ? "email_review_required" : "availability_email_delivery");
            const lifecycle = action.actionType === "leader_summary" ? emailLifecycle
              : emailSelected && !smsSelected ? emailLifecycle
              : smsSelected && !emailSelected ? smsDelivery.lifecycle || "availability_sms_delivery"
                : "availability_channel_delivery";
            const state = reviewRequired && !pending ? "review_required"
              : allSkipped ? "skipped" : completed ? "completed"
                : retryAt ? "retryable_failure" : "pending";
            const errors = selected.map((delivery) => delivery.reason).filter(Boolean);
            const error = errors[0] || null;
            const combined = { lifecycle, purpose,
              channels: { email: emailSelected ? emailDelivery : { selected: false, completed: true },
                sms: smsSelected ? smsDelivery : { selected: false, completed: true } },
              emailSelected, smsSelected,
              recipientCount: Number(emailDelivery.recipientCount || 0),
              acceptedCount: Number(emailDelivery.acceptedCount || 0),
              emailEligibleCount: Number(emailDelivery.emailEligibleCount || 0),
              noEmailContactCount: Number(emailDelivery.noEmailContactCount || 0),
              preferenceSkippedCount: Number(emailDelivery.preferenceSkippedCount || 0),
              failedCount: Number(emailDelivery.failedCount || 0),
              suppressedCount: Number(emailDelivery.suppressedCount || 0),
              retryableFailureCount: Number(emailDelivery.retryableFailureCount || 0),
              uncertainCount: Number(emailDelivery.uncertainCount || 0),
              pendingCount: Number(emailDelivery.pendingCount || 0),
              intentCount: Number(emailDelivery.intentCount || 0),
              responsesReceived: Number(emailDelivery.responsesReceived || 0),
              responsesOutstanding: Number(emailDelivery.responsesOutstanding || 0),
              volunteersRequested: Number(emailDelivery.volunteersRequested || 0),
              initialNotificationUncertainCount: Number(emailDelivery.initialNotificationUncertainCount || 0),
              initialNotificationNotAcceptedCount: Number(emailDelivery.initialNotificationNotAcceptedCount || 0),
              lateInitialNotificationSkippedCount: Number(emailDelivery.lateInitialNotificationSkippedCount || 0),
              responseMetadataReviewCount: Number(emailDelivery.responseMetadataReviewCount || 0),
              smsRecipientCount: Number(smsDelivery.smsRecipientCount || 0),
              smsEligibleCount: Number(smsDelivery.smsEligibleCount || 0),
              smsPreparedCount: Number(smsDelivery.smsPreparedCount || 0),
              smsPendingCount: Number(smsDelivery.smsPendingCount || 0),
              smsSegmentCount: Number(smsDelivery.smsSegmentCount || 0),
              smsAcceptedCount: Number(smsDelivery.smsAcceptedCount || 0),
              smsAcceptedSegmentCount: Number(smsDelivery.smsAcceptedSegmentCount || 0),
              smsDeliveredCount: Number(smsDelivery.smsDeliveredCount || 0),
              smsFailedCount: Number(smsDelivery.smsFailedCount || 0),
              smsRetryableFailureCount: Number(smsDelivery.smsRetryableFailureCount || 0),
              smsUncertainCount: Number(smsDelivery.smsUncertainCount || 0),
              smsReviewRequiredCount: Number(smsDelivery.smsReviewRequiredCount || 0),
              smsExcludedCount: Number(smsDelivery.smsExcludedCount || 0),
              smsMissingConsentCount: Number(smsDelivery.smsMissingConsentCount || 0),
              smsOptedOutCount: Number(smsDelivery.smsOptedOutCount || 0),
              smsNoMobileCount: Number(smsDelivery.smsNoMobileCount || 0),
              smsSharedNumberCount: Number(smsDelivery.smsSharedNumberCount || 0),
              ...(errors.length ? { reason: error } : {}) };
            const blockedWithoutRetry = selected.some((delivery) => delivery.blocked && !delivery.retryAt);
            const finalized = await finalizeAction({ action, claimToken: runClaimToken, state,
              enabledOverride: state === "retryable_failure" || state === "pending" && !blockedWithoutRetry,
              error, result: combined, retryAt,
              releaseAttempt: Boolean(retryAt || blockedWithoutRetry || smsDelivery.preparedOnly || emailDelivery.executeDeferred),
            });
            if (!finalized) counts.staleClaims += 1;
            else if (state === "skipped") counts.skipped += 1;
            else if (state === "completed") counts.completed += 1;
            else if (state === "review_required") counts.reviewRequired += 1;
            else if (state === "retryable_failure" && purpose === "availability_follow_up" &&
              emailDelivery.lifecycle === "waiting_for_initial_acceptance_interval") counts.waitingForDelivery += 1;
            else if (state === "retryable_failure") counts.retryableFailures += 1;
            else counts.waitingForDelivery += 1;
            logger.info({ event: "scheduling_processor.availability_channel_delivery", runId, operationMode: mode,
              churchId: action.churchId, teamId: action.teamId, periodId: action.periodId,
              cycleId: action.cycleId, actionId: action.actionId, purpose, emailSelected, smsSelected,
              lifecycle: state, acceptedCount: combined.acceptedCount,
              smsAcceptedCount: combined.smsAcceptedCount, smsPendingCount: combined.smsPendingCount,
              smsEligibleCount: combined.smsEligibleCount, smsReviewRequiredCount: combined.smsReviewRequiredCount });
            continue;
          }
          const waitingReason = "This action is waiting for availability notification delivery to be enabled.";
          const finalized = await finalizeAction({ action, claimToken: runClaimToken, state: "pending", enabledOverride: false,
            error: waitingReason, result: { reason: "notification_delivery_disabled", waitingForDelivery: true } });
          if (finalized) counts.waitingForDelivery += 1;
          else counts.staleClaims += 1;
          continue;
        }
        if (!await renewClaim({ action, claimToken: runClaimToken })) {
          heartbeatLost = true;
          counts.staleClaims += 1;
          continue;
        }
          const result = await createAvailabilityRequest({
          churchId: action.churchId,
          teamId: action.teamId,
          cycle: current.cycle,
          operationId: `scheduling-availability-${action.cycleId}`,
        });
        const emailActivatedAt = Date.parse(current.defaults?.availabilityEmailDeliveryActivatedAt || "");
        const emailDeliveryActive = current.defaults?.availabilityEmailDeliveryEnabled === true;
        const emailActionDateIsFuture = Number.isFinite(emailActivatedAt) && Date.parse(action.dueAt || "") >= emailActivatedAt;
        const selectedChannels = availabilityChannels(current.defaults, current.override, "availability_request");
        const emailAuthorizedThisRun = mode === "live" && automaticEmailDeliveryEnabled && emailDeliveryConfigured &&
          emailDeliveryActive && emailActionDateIsFuture && selectedChannels.email;
        const smsActivatedAt = Date.parse(current.defaults?.automaticSmsDeliveryActivatedAt || "");
        const smsActionDateIsFuture = Number.isFinite(smsActivatedAt) && Date.parse(action.dueAt || "") >= smsActivatedAt;
        const smsAuthorizedThisRun = mode !== "dry-run" && selectedChannels.sms &&
          current.defaults?.automaticSmsDeliveryEnabled === true && Boolean(current.defaults?.automaticSmsDeliveryAuthorizedBy) &&
          smsActionDateIsFuture;
        const finalized = await finalizeAction({ action, claimToken: runClaimToken,
          state: result.skipped ? "skipped" : "completed",
          enableEmailDelivery: emailAuthorizedThisRun,
          enableAvailabilitySms: smsAuthorizedThisRun,
          deliveryAuthorization: emailAuthorizedThisRun
            ? { kind: "automatic", authorizedAt: now().toISOString(),
                activationBoundaryAt: current.defaults.availabilityEmailDeliveryActivatedAt, authorizedBy: null }
            : null,
          requiresCatchUpAuthorization: emailDeliveryActive && Number.isFinite(emailActivatedAt) && !emailActionDateIsFuture,
          error: result.skipped ? result.reason : null,
          result: { formId: result.formId, recipientCount: Number(result.recipientCount || 0),
            skippedRecipientCount: Number(result.skippedRecipientCount || 0), reused: Boolean(result.reused),
            ...(result.skipped ? { reason: result.reason } : {}) } });
        if (finalized && result.skipped) counts.skipped += 1;
        else if (finalized) counts.completed += 1;
        else counts.staleClaims += 1;
      } catch (error) {
        if (heartbeatLost) {
          counts.staleClaims += 1;
          continue;
        }
        const retryable = !error?.reviewRequired && (error?.retryable === true || error?.code === "UNAVAILABLE" || error?.code === "DEADLINE_EXCEEDED" || error?.code === "ABORTED");
        const attemptCount = Number(action.attemptCount || 0);
        const canRetry = retryable && attemptCount < limits.maxAttempts;
        const delay = Math.min(60 * 60 * 1000, 30_000 * (2 ** Math.max(0, attemptCount - 1)));
        const safeMessage = String(error?.safeMessage || error?.message || "Scheduling operation failed.")
          .replace(/https?:\/\/\S+/gi, "[URL]")
          .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
          .replace(/\+?\d[\d ().-]{7,}\d/g, "[phone]")
          .slice(0, 240);
        const failureClass = retryable ? "transient" : error?.reviewRequired ? "review_required" : "uncertain_or_permanent";
        const finalized = await finalizeAction({
          action,
          claimToken: runClaimToken,
          state: canRetry ? "retryable_failure" : "review_required",
          error: safeMessage,
          result: { failureClass },
          retryAt: canRetry ? new Date(now().getTime() + delay).toISOString() : null,
        });
        if (!finalized) counts.staleClaims += 1;
        else if (canRetry) counts.retryableFailures += 1;
        else counts.reviewRequired += 1;
      } finally {
        clearInterval(heartbeatTimer);
        await heartbeatInFlight;
      }
    }
    return counts;
  };

  const discoverDueActions = async ({ scope, limit, selectedCycle }) => {
    const dueBefore = now().toISOString();
    const candidates = [];
    const appendQuery = async (state, field, operator, value) => {
      let query = firestore.collection(collections.teamSchedulingActions)
        .where("enabled", "==", true)
        .where("state", "==", state)
        .where(field, operator, value)
        .orderBy(field, "asc");
      if (scope.churchId) query = query.where("churchId", "==", scope.churchId);
      if (scope.teamId) query = query.where("teamId", "==", scope.teamId);
      if (scope.periodId) query = query.where("periodId", "==", scope.periodId);
      if (scope.requestedCycleId) query = query.where("cycleId", "==", scope.requestedCycleId);
      const result = await query.limit(limit).get();
      for (const doc of result.docs) {
        const action = { actionId: doc.id, ...doc.data(), scope };
        if (matchesScope(action, scope) && Date.parse(action.dueAt || "") <= now().getTime()) candidates.push(action);
      }
    };
    const appendReminderQuery = async (state, field, operator, value) => {
      let query = firestore.collection(collections.teamSchedulingActions)
        .where("enabled", "==", true)
        .where("state", "==", state)
        .where("actionType", "==", "upcoming_service_reminder")
        .where("cycleId", "==", "")
        .where(field, operator, value)
        .orderBy(field, "asc");
      if (scope.churchId) query = query.where("churchId", "==", scope.churchId);
      if (scope.teamId) query = query.where("teamId", "==", scope.teamId);
      const result = await query.limit(limit).get();
      for (const doc of result.docs) {
        const action = { actionId: doc.id, ...doc.data(), scope };
        if (matchesScope(action, scope) && Date.parse(action.dueAt || "") <= now().getTime()) candidates.push(action);
      }
    };

    // A cycle-scoped invocation can use its durable action list directly. A
    // church/team/period invocation must still query the bounded due queue:
    // publication notifications are standalone actions and intentionally do
    // not require a scheduling cycle or belong to its plannedActionIds.
    if (selectedCycle?.plannedActionIds?.length && scope.requestedCycleId) {
      const snapshots = await Promise.all(selectedCycle.plannedActionIds.map((id) =>
        firestore.collection(collections.teamSchedulingActions).doc(id).get(),
      ));
      for (const snapshot of snapshots) {
        if (!snapshot.exists) continue;
        const action = { actionId: snapshot.id, ...snapshot.data(), scope };
        const eligibleState = action.state === "pending" || action.state === "retryable_failure" ||
          (action.state === "claimed" && Date.parse(action.claimExpiresAt || "") <= now().getTime());
        const eligibleTime = action.state === "retryable_failure"
          ? Date.parse(action.nextAttemptAt || "") <= now().getTime()
          : Date.parse(action.dueAt || "") <= now().getTime();
        if (action.enabled && eligibleState && eligibleTime && matchesScope(action, scope)) candidates.push(action);
      }
      await Promise.all([
        appendReminderQuery("pending", "dueAt", "<=", dueBefore),
        appendReminderQuery("retryable_failure", "nextAttemptAt", "<=", dueBefore),
        appendReminderQuery("claimed", "claimExpiresAt", "<=", dueBefore),
      ]);
    } else {
      await Promise.all([
        appendQuery("pending", "dueAt", "<=", dueBefore),
        appendQuery("retryable_failure", "nextAttemptAt", "<=", dueBefore),
        appendQuery("claimed", "claimExpiresAt", "<=", dueBefore),
      ]);
    }
    const unique = [...new Map(candidates.map((action) => [action.actionId, action])).values()];
    const priority = (action) => action.actionType === "assignment_confirmation_follow_up" ? 0 :
      action.actionType === "upcoming_service_reminder" ? 2 : 1;
    return unique.sort((left, right) => priority(left) - priority(right) ||
      Date.parse(left.dueAt || "") - Date.parse(right.dueAt || "") || left.actionId.localeCompare(right.actionId));
  };

  const validateScope = ({ churchId, teamId, periodId, requestedCycleId, limit }) => {
    const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
    for (const [label, value] of [["church", churchId], ["team", teamId], ["cycle", requestedCycleId]]) {
      if (value && !idPattern.test(value)) throw new Error(`The ${label} scope is malformed.`);
    }
    if (teamId && !churchId) throw new Error("A team scope requires --church.");
    if (periodId && (!churchId || !teamId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(periodId))) {
      throw new Error("A period scope requires --church, --team, and a valid YYYY-MM period.");
    }
    const numericLimit = Number(limit);
    if (!Number.isSafeInteger(numericLimit) || numericLimit < 1 || numericLimit > limits.actionsPerRun) {
      throw new Error(`Limit must be a whole number from 1 to ${limits.actionsPerRun}.`);
    }
  };

  const runProcessor = async ({
    mode = "dry-run",
    churchId = "",
    teamId = "",
    periodId = "",
    cycleId: requestedCycleId = "",
    limit = limits.actionsPerRun,
    runId = randomUUID(),
    signal,
  } = {}) => {
    if (!new Set(["dry-run", "execute", "live"]).has(mode)) throw new Error("Mode must be dry-run, execute, or live.");
    churchId = String(churchId || "").trim();
    teamId = String(teamId || "").trim();
    periodId = String(periodId || "").trim();
    requestedCycleId = String(requestedCycleId || "").trim();
    validateScope({ churchId, teamId, periodId, requestedCycleId, limit: limit ?? limits.actionsPerRun });
    const startedAt = now().getTime();
    const startIso = now().toISOString();
    const safeLimit = Number(limit ?? limits.actionsPerRun);
    const smsRunContext = mode !== "dry-run" ? createSmsRunContext() : null;
    const manualEmailRunBudget = { limit: SCHEDULING_PROCESSOR_LIMITS.manualScheduleEmailsPerRun, consumed: 0 };
    let selectedCycle = null;
    const selectedCycleLookupId = requestedCycleId || (churchId && teamId && periodId
      ? cycleId(churchId, teamId, periodId) : "");
    if (requestedCycleId) {
      selectedCycle = await getData(collections.teamSchedulingCycles, requestedCycleId);
      if (!selectedCycle || (churchId && selectedCycle.churchId !== churchId) || (teamId && selectedCycle.teamId !== teamId) || (periodId && selectedCycle.periodId !== periodId)) {
        throw new Error("The requested cycle does not match the selected church, team, and period.");
      }
      churchId = selectedCycle.churchId;
      teamId = selectedCycle.teamId;
      periodId = selectedCycle.periodId;
    } else if (selectedCycleLookupId) {
      selectedCycle = await getData(collections.teamSchedulingCycles, selectedCycleLookupId);
    }
    const scope = { churchId, teamId, periodId, requestedCycleId };
    const zeroCounts = () => ({ claimed: 0, completed: 0, skipped: 0, retryableFailures: 0,
      reviewRequired: 0, staleClaims: 0, expiredClaimsRecovered: 0, waitingForDelivery: 0 });
    const addCounts = (left, right) => Object.fromEntries(Object.keys(left).map((key) => [key, left[key] + right[key]]));
    let discovery;
    let dueCandidates = [];
    let executionCounts = zeroCounts();
    if (mode === "dry-run") {
      discovery = await discoverAndEnsure({ dryRun: true, churchId, teamId, periodId,
        requestedCycleId, deadlineAt: startedAt + limits.budgetMs, signal, mode });
      const reminderDiscovery = await discoverUpcomingServiceReminders({ mode, churchId, teamId, periodId,
        deadlineAt: startedAt + limits.budgetMs, signal });
      discovery.summary = { ...discovery.summary, ...reminderDiscovery.summary };
      discovery.actions.push(...reminderDiscovery.actions);
      if (selectedCycleLookupId && !selectedCycle) selectedCycle = await getData(collections.teamSchedulingCycles, selectedCycleLookupId);
      dueCandidates = await discoverDueActions({ scope, limit: safeLimit, selectedCycle });
    } else {
      // Give already-due and expired work the first execution slice. Discovery
      // then gets an independent bounded slice, followed by one pass over newly
      // created due actions with any time and action capacity still available.
      const earlyCandidates = await discoverDueActions({ scope, limit: safeLimit, selectedCycle });
      const earlyCounts = await processDueActions({ candidates: earlyCandidates, runId, mode,
        maxActions: safeLimit, signal, startedAt, smsRunContext, manualEmailRunBudget,
        stopAt: startedAt + Math.floor(limits.budgetMs * 0.4) });
      executionCounts = addCounts(executionCounts, earlyCounts);
      discovery = await discoverAndEnsure({ dryRun: false, churchId, teamId, periodId,
        requestedCycleId, deadlineAt: startedAt + Math.floor(limits.budgetMs * 0.82), signal, mode });
      const reminderDiscovery = await discoverUpcomingServiceReminders({ mode, churchId, teamId, periodId,
        deadlineAt: startedAt + Math.floor(limits.budgetMs * 0.9), signal });
      discovery.summary = { ...discovery.summary, ...reminderDiscovery.summary };
      discovery.actions.push(...reminderDiscovery.actions);
      if (selectedCycleLookupId) selectedCycle = await getData(collections.teamSchedulingCycles, selectedCycleLookupId);
      const newlyDue = await discoverDueActions({ scope, limit: safeLimit, selectedCycle });
      dueCandidates = [...new Map([...earlyCandidates, ...newlyDue].map((action) => [action.actionId, action])).values()];
      const remainingActions = Math.max(0, safeLimit - executionCounts.claimed);
      if (remainingActions > 0) {
        const lateCounts = await processDueActions({ candidates: newlyDue, runId, mode,
          maxActions: remainingActions, signal, startedAt, smsRunContext, manualEmailRunBudget,
          stopAt: startedAt + limits.budgetMs });
        executionCounts = addCounts(executionCounts, lateCounts);
      }
      // Form creation can durably add the separate email action while due
      // actions are being processed. Pick it up in the same bounded live run
      // when the request action left enough capacity and time.
      if (mode === "live" && executionCounts.claimed < safeLimit &&
          !signal?.aborted && now().getTime() < startedAt + limits.budgetMs) {
        const postCreationDue = await discoverDueActions({ scope, limit: safeLimit, selectedCycle });
        dueCandidates = [...new Map([...dueCandidates, ...postCreationDue].map((action) => [action.actionId, action])).values()];
        const postCreationCounts = await processDueActions({ candidates: postCreationDue, runId, mode,
          maxActions: Math.max(0, safeLimit - executionCounts.claimed), signal,
          startedAt, smsRunContext, manualEmailRunBudget, stopAt: startedAt + limits.budgetMs });
        executionCounts = addCounts(executionCounts, postCreationCounts);
      }
    }
    const discoveryActionByKey = new Map(discovery.actions.map((action) =>
      [`${action.cycleId}|${action.actionType}`, action]));
    const dueActionKeys = new Set(dueCandidates.map((action) => `${action.cycleId}|${action.actionType}`));
    const dueActionIds = new Set(dueCandidates.map((action) => action.actionId));
    const dryRunActions = mode === "dry-run" ? [
      ...dueCandidates.map((action) => ({
        churchId: action.churchId, teamId: action.teamId, periodId: action.periodId,
        cycleId: action.cycleId, actionType: action.actionType, dueAt: action.dueAt,
        ...(discoveryActionByKey.get(`${action.cycleId}|${action.actionType}`)?.availabilityPreview
          ? { availabilityPreview: discoveryActionByKey.get(`${action.cycleId}|${action.actionType}`).availabilityPreview }
          : {}),
        ...(discoveryActionByKey.get(`${action.cycleId}|${action.actionType}`)?.preparationPreview
          ? { preparationPreview: discoveryActionByKey.get(`${action.cycleId}|${action.actionType}`).preparationPreview }
          : {}),
        existingCycle: true, wouldBe: "claim",
        projectedState: action.state === "claimed" ? "expired_claim_recovery" : action.state,
        attemptCount: Number(action.attemptCount || 0),
        why: action.state === "claimed" ? "The prior claim expired and can be recovered." :
          action.state === "retryable_failure" ? "The retry time has arrived." : "The action is due and eligible for a claim.",
      })),
      ...discovery.actions.filter((action) => action.actionId
        ? !dueActionIds.has(action.actionId)
        : !dueActionKeys.has(`${action.cycleId}|${action.actionType}`)).map((action) => ({
        churchId: action.churchId, teamId: action.teamId, periodId: action.periodId,
        cycleId: action.cycleId, actionType: action.actionType, dueAt: action.dueAt,
        existingCycle: action.existingCycle, wouldBe: action.wouldBe,
        ...(action.availabilityPreview ? { availabilityPreview: action.availabilityPreview } : {}),
        ...(action.preparationPreview ? { preparationPreview: action.preparationPreview } : {}),
        projectedState: action.projectedState, why: action.why,
      })),
    ] : [];
    const result = {
      runId,
      mode,
      startedAt: startIso,
      completedAt: now().toISOString(),
      durationMs: now().getTime() - startedAt,
      summary: { ...discovery.summary, ...executionCounts, dueActionsDiscovered: dueCandidates.length,
        manualScheduleEmailBudget: { limit: manualEmailRunBudget.limit, consumed: manualEmailRunBudget.consumed } },
      actions: dryRunActions.slice(0, safeLimit),
    };
    logger.info({ event: "scheduling_processor.completed", ...result });
    return result;
  };

  const executionLeaseId = `${processorStateNamespace}-execution-lease`;
  const run = async (options = {}) => {
    const mode = options.mode || "dry-run";
    if (mode === "dry-run" || !new Set(["execute", "live"]).has(mode)) {
      return runProcessor(options);
    }
    const runId = options.runId || randomUUID();
    const leaseToken = randomUUID();
    const leaseRef = firestore.collection(processorStateCollection).doc(executionLeaseId);
    const acquiredAt = now();
    const acquiredAtIso = acquiredAt.toISOString();
    const leaseMs = Math.max(
      60_000,
      Number(limits.budgetMs || SCHEDULING_PROCESSOR_LIMITS.budgetMs) +
        Number(limits.claimLeaseMs || SCHEDULING_PROCESSOR_LIMITS.claimLeaseMs),
    );
    const leaseUntil = new Date(acquiredAt.getTime() + leaseMs).toISOString();
    const claim = await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(leaseRef);
      const current = snapshot.exists ? snapshot.data() : null;
      const currentLeaseUntil = Date.parse(current?.leaseUntil || "");
      if (current?.state === "claimed" && Number.isFinite(currentLeaseUntil) &&
          currentLeaseUntil > acquiredAt.getTime()) {
        return { acquired: false, leaseUntil: current.leaseUntil };
      }
      transaction.set(leaseRef, {
        namespace: processorStateNamespace,
        state: "claimed",
        leaseToken,
        runId,
        leaseStartedAt: acquiredAtIso,
        leaseUntil,
        updatedAt: acquiredAtIso,
      });
      return { acquired: true, recoveredExpiredLease: Boolean(current?.state === "claimed") };
    });
    if (!claim.acquired) {
      const completedAt = now().toISOString();
      const result = {
        runId,
        mode,
        startedAt: acquiredAtIso,
        completedAt,
        durationMs: now().getTime() - acquiredAt.getTime(),
        skipped: true,
        reason: "another_processor_run_is_active",
        leaseUntil: claim.leaseUntil,
        summary: {
          claimed: 0, completed: 0, skipped: 0, retryableFailures: 0,
          reviewRequired: 0, staleClaims: 0, expiredClaimsRecovered: 0,
          waitingForDelivery: 0, dueActionsDiscovered: 0,
        },
        actions: [],
      };
      logger.info({ event: "scheduling_processor.overlap_skipped", ...result });
      return result;
    }

    try {
      const result = await runProcessor({ ...options, mode, runId });
      if (claim.recoveredExpiredLease) result.expiredExecutionLeaseRecovered = true;
      return result;
    } finally {
      try {
        await firestore.runTransaction(async (transaction) => {
          const snapshot = await transaction.get(leaseRef);
          if (!snapshot.exists || snapshot.data()?.leaseToken !== leaseToken) return;
          const releasedAt = now().toISOString();
          transaction.set(leaseRef, {
            namespace: processorStateNamespace,
            state: "released",
            leaseToken: null,
            runId,
            leaseUntil: null,
            releasedAt,
            updatedAt: releasedAt,
          });
        });
      } catch (error) {
        logger.error({
          event: "scheduling_processor.lease_release_failed",
          runId,
          errorName: error?.name || "Error",
        });
      }
    }
  };

  return { run };
};
