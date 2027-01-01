import crypto from "node:crypto";
import {
  recoverExpiredSchedulingEmailLease,
  suppressUnclaimedSchedulingEmail,
} from "./schedulingEmailIntentLifecycle.js";
import {
  acceptScheduleAssignmentEmail,
  claimScheduleAssignmentEmail,
  claimScheduleAssignmentReservations,
  confirmScheduleAssignmentEmailDispatch,
  finishScheduleAssignmentEmail,
  isScheduleAssignmentCoverageAccepted,
  scheduleAssignmentCoverageRows,
  scheduleAssignmentEmailIdentity,
  scheduleAssignmentReservationRows,
  updateScheduleAssignmentReservationState,
} from "./scheduleAssignmentEmailDelivery.js";
import { deliveryKey } from "./notificationLedger.js";
import {
  getScheduleAssignedMemberIds,
  getScheduleMemberAssignments,
  mapWithConcurrency,
  scheduleSlotMemberId,
} from "./scheduleInitialSms.js";
import { publishedScheduleNotificationChannelIncludes, resolvePublishedScheduleNotificationChannel,
  resolvePublishedScheduleNotificationAuthorization, schedulingSettingsIdFor } from "./schedulingCycles.js";
import { buildAcceptedAssignmentConfirmationFollowUpWork } from "./schedulingAssignmentConfirmationFollowUp.js";
import { createScheduleCommunicationContentSnapshot } from "./scheduleCommunicatedState.js";

const MAX_RECIPIENTS = 200;
const MAX_SLOTS = 400;
const MAX_INTENTS = 500;
const MAX_DISPATCHES_PER_RUN = 12;
const DISPATCH_CONCURRENCY = 4;
const SEND_LEASE_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const SAFE_RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;

const stableValue = (value) => {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
  }
  return value;
};

export const publishedScheduleAssignmentSnapshotHash = (schedule, hashValue) => hashValue(JSON.stringify(stableValue({
  teamId: schedule?.teamId || "",
  assignments: schedule?.assignments || {},
  occurrences: schedule?.occurrences || [],
  guests: schedule?.guests || [],
})));

const clean = (value) => String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
const validEmail = (value) => {
  const email = String(value || "").trim().toLowerCase();
  return email && email.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
};

export const combinePublishedScheduleNotificationResults = ({
  emailSelected,
  smsSelected,
  email = { completed: true, skipped: true },
  sms = { completed: true, skipped: true },
} = {}) => {
  const selectedResults = [
    ...(emailSelected ? [{ channel: "email", result: email }] : []),
    ...(smsSelected ? [{ channel: "sms", result: sms }] : []),
  ];
  const isTerminal = (result) => result?.completed === true || result?.skipped === true || result?.reviewRequired === true;
  const pendingChannels = selectedResults.filter(({ result }) => !isTerminal(result));
  const reviewRequiredChannels = selectedResults
    .filter(({ result }) => result?.reviewRequired === true)
    .map(({ channel }) => channel);
  const retryTimes = selectedResults.map(({ result }) => result?.retryAt).filter(Boolean)
    .map((value) => Date.parse(value)).filter(Number.isFinite);
  const retryAt = retryTimes.length ? new Date(Math.min(...retryTimes)).toISOString() : null;
  const smsFailureReasons = [...new Set((Array.isArray(sms?.smsFailureReasons) ? sms.smsFailureReasons : [])
    .map((value) => String(value || "").slice(0, 240)).filter(Boolean))].slice(0, 5);
  const reasons = [email?.reason, sms?.reason, ...smsFailureReasons].filter(Boolean);
  const blocked = selectedResults.some(({ result }) => result?.blocked === true);
  const reviewRequired = pendingChannels.length === 0 && reviewRequiredChannels.length > 0;
  const preparedOnly = selectedResults.some(({ result }) => result?.preparedOnly === true);
  const skipped = selectedResults.length === 0 || selectedResults.every(({ result }) => result?.skipped === true);
  const completed = pendingChannels.length === 0 && reviewRequiredChannels.length === 0;
  return {
    ...email,
    skipped,
    completed,
    ...(retryAt ? { retryAt } : {}),
    ...(blocked ? { blocked: true } : {}),
    reviewRequired,
    reviewRequiredChannels,
    emailSelected: Boolean(emailSelected),
    smsSelected: Boolean(smsSelected),
    emailCompleted: Boolean(emailSelected && (email?.completed === true || email?.skipped === true)),
    smsCompleted: Boolean(smsSelected && (sms?.completed === true || sms?.skipped === true)),
    emailLifecycle: String(email?.lifecycle || (emailSelected ? "published_schedule_email_pending" : "published_schedule_email_not_selected")).slice(0, 100),
    smsLifecycle: String(sms?.lifecycle || (smsSelected ? "published_schedule_sms_pending" : "published_schedule_sms_not_selected")).slice(0, 100),
    ...(emailSelected && email?.reviewRequired ? { emailReviewRequired: true } : {}),
    ...(smsSelected && sms?.reviewRequired ? { smsReviewRequired: true } : {}),
    ...(preparedOnly ? { preparedOnly: true } : {}),
    ...(sms?.workDeferred === true ? { workDeferred: true } : {}),
    ...(sms?.retryableFailure === true ? { retryableFailure: true } : {}),
    ...(reasons.length ? { reason: reasons.join(" ") } : {}),
    lifecycle: completed ? "published_schedule_notifications_complete"
      : retryAt ? "published_schedule_notifications_pending"
        : preparedOnly ? "published_schedule_notifications_prepared"
          : reviewRequired ? "published_schedule_notification_review_required"
            : "published_schedule_notifications_pending",
    emailResult: email,
    smsResult: sms,
    smsRecipientCount: Number(sms?.smsRecipientCount || 0),
    smsEligibleCount: Number(sms?.smsEligibleCount || 0),
    smsPreparedCount: Number(sms?.smsPreparedCount || 0),
    smsPendingCount: Number(sms?.smsPendingCount ?? sms?.smsQueuedCount ?? 0),
    smsQueuedCount: Number(sms?.smsQueuedCount || 0),
    smsAcceptedCount: Number(sms?.smsAcceptedCount || 0),
    smsAcceptedSegmentCount: Number(sms?.smsAcceptedSegmentCount || 0),
    smsDeliveredCount: Number(sms?.smsDeliveredCount || 0),
    smsFailedCount: Number(sms?.smsFailedCount || 0),
    smsRetryableFailureCount: Number(sms?.smsRetryableFailureCount || 0),
    smsUncertainCount: Number(sms?.smsUncertainCount || 0),
    smsUncertainSegmentCount: Number(sms?.smsUncertainSegmentCount || 0),
    smsExcludedCount: Number(sms?.smsExcludedCount || 0),
    smsMissingConsentCount: Number(sms?.smsMissingConsentCount || 0),
    smsOptedOutCount: Number(sms?.smsOptedOutCount || 0),
    smsNoMobileCount: Number(sms?.smsNoMobileCount || 0),
    smsSharedNumberCount: Number(sms?.smsSharedNumberCount || 0),
    smsSegmentCount: Number(sms?.smsSegmentCount || 0),
    smsReviewRequiredCount: Number(sms?.smsReviewRequiredCount || 0),
    smsFailureReasons,
  };
};

export const createSchedulingPublishedScheduleNotificationOperation = ({
  COLLECTIONS,
  requireFirestore,
  getDoc,
  getUserByUid,
  getMembershipForUser,
  normalizeEmail,
  resolveMemberAddress,
  normalizeNotificationPreferences,
  isNotificationEnabled,
  hashValue,
  isValidPortableTimeZone,
  sendEmail,
  emailDeliveryConfigured,
  automaticEmailDeliveryEnabled,
  dispatchAutomaticScheduleSms = async () => ({ blocked: true, completed: false,
    reason: "Automatic schedule SMS delivery is unavailable." }),
  renderScheduleAssignmentEmail,
  buildAssignmentResponseUrl,
  appBaseUrl,
}) => {
  const stamp = (now) => now().toISOString();
  const identityFor = ({ churchId, scheduleId, memberId, email, slots }) =>
    scheduleAssignmentEmailIdentity({ churchId, scheduleId, memberId, email, slots, hashValue });

  const operationIntents = async (db, action) => {
    const result = await db.collection(COLLECTIONS.notificationIntents)
      .where("operationId", "==", action.actionId).limit(MAX_INTENTS + 1).get();
    return result.docs;
  };

  const suppressOperationIntents = async ({ db, action, claimToken, reason, now }) => {
    const docs = await operationIntents(db, action);
    if (docs.length > MAX_INTENTS) return { reviewRequired: true, completed: false,
      reason: "The notification exceeded its safe intent limit. Reduce the schedule audience and ask an administrator to review it." };
    const actionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId);
    let suppressedCount = 0;
    const pendingLeases = [];
    let uncertainCount = 0;
    for (const doc of docs) {
      const row = doc.data();
      if (row.churchId !== action.churchId || row.operationId !== action.actionId) continue;
      const coverageRefs = (row.assignmentCoverage || []).map((slot) =>
        slot?.id ? db.collection(COLLECTIONS.notificationDeliveries).doc(slot.id) : null).filter(Boolean);
      const reservationRows = scheduleAssignmentReservationRows({ churchId: action.churchId,
        scheduleId: action.scheduleId, memberId: row.recipientId, slots: row.assignmentCoverage || [],
        hashValue, collections: COLLECTIONS, db });
      const recovered = await recoverExpiredSchedulingEmailLease({ db, ref: doc.ref, actionRef,
        actionClaimToken: claimToken, coverageRefs, reservationRows,
        reservationOwnerOperationId: action.actionId, reservationIntentId: action.actionId,
        timestamp: () => stamp(now), now });
      if (recovered.stale) return { blocked: true, completed: false,
        reason: "The published schedule notification claim is no longer current." };
      if (recovered.active) pendingLeases.push(recovered.leaseExpiresAt);
      if (row.status === "unknown" || row.status === "review_required" || recovered.recovered) uncertainCount += 1;
      if (recovered.active || recovered.recovered || row.status === "sending" ||
          row.status === "unknown" || row.status === "review_required") continue;
      const suppressed = await suppressUnclaimedSchedulingEmail({ db, ref: doc.ref, reason,
        timestamp: () => stamp(now), actionRef, actionClaimToken: claimToken, now });
      if (suppressed) {
        suppressedCount += 1;
      } else if (await actionClaimWasLost({ db, actionRef, claimToken, now })) {
        return { blocked: true, completed: false, reason: "The published schedule notification claim is no longer current." };
      }
    }
    const latest = await operationIntents(db, action);
    for (const doc of latest) {
      const row = doc.data();
      if (row.churchId !== action.churchId || row.operationId !== action.actionId) continue;
      if (row.status === "sending") pendingLeases.push(row.sendLeaseExpiresAt || "");
      if (row.status === "unknown" || row.status === "review_required") uncertainCount += 1;
    }
    const retryAt = pendingLeases.map((value) => Date.parse(value || "")).filter(Number.isFinite)
      .sort((left, right) => left - right)[0];
    if (pendingLeases.length) return { skipped: true, completed: false, suppressedCount, pendingCount: pendingLeases.length,
      retryAt: new Date(retryAt || now().getTime() + 30_000).toISOString(), reason,
      lifecycle: "published_schedule_notifications_pending" };
    if (uncertainCount) return { skipped: false, completed: false, reviewRequired: true, suppressedCount, uncertainCount,
      reason: "One or more interrupted schedule notifications need review.",
      lifecycle: "published_schedule_notification_review_required" };
    return { skipped: true, completed: true, suppressedCount, reason,
      lifecycle: "published_schedule_notification_suppressed" };
  };

  const actionClaimWasLost = async ({ db, actionRef, claimToken, now }) => {
    const savedAction = await actionRef.get();
    return !savedAction.exists || savedAction.data().state !== "claimed" ||
      savedAction.data().claimToken !== claimToken || Date.parse(savedAction.data().claimExpiresAt || "") <= now().getTime();
  };

  const readAuthorization = async ({ db, action, claimToken, now, schedule: scheduleOverride = null }) => {
    const [church, defaults, team, override, savedAction, schedule] = await Promise.all([
      getDoc(COLLECTIONS.churches, action.churchId),
      getDoc(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId: action.churchId })),
      getDoc(COLLECTIONS.teams, action.teamId),
      getDoc(COLLECTIONS.teamSchedulingAutomationSettings, schedulingSettingsIdFor({ churchId: action.churchId, teamId: action.teamId })),
      getDoc(COLLECTIONS.teamSchedulingActions, action.actionId),
      scheduleOverride || getDoc(COLLECTIONS.teamSchedules, action.scheduleId),
    ]);
    if (savedAction?.state !== "claimed" || !claimToken || savedAction.claimToken !== claimToken ||
        !(Date.parse(savedAction.claimExpiresAt || "") > now().getTime())) {
      return { eligible: false, claimLost: true,
        reason: "The published schedule notification claim is no longer current." };
    }
    if (savedAction.manualDeliveryInProgress) {
      return { eligible: false, reviewRequired: true,
        reason: "A manual schedule email may have been interrupted. Review delivery history before automatic sending." };
    }
    if (savedAction.cancelRequestedAt) {
      return { eligible: false, obsolete: true, reason: "The schedule was unpublished before initial email delivery." };
    }
    if (!church || church.archivedAt || church.status && church.status !== "active" ||
        !team || team.churchId !== action.churchId || team.archivedAt ||
        !schedule || schedule.churchId !== action.churchId || schedule.teamId !== action.teamId || schedule.archivedAt ||
        schedule.published === false) {
      return { eligible: false, obsolete: true, reason: "The published schedule is no longer active for this team." };
    }
    const effectiveChannel = resolvePublishedScheduleNotificationChannel({ defaults, override });
    const notificationAuthorization = resolvePublishedScheduleNotificationAuthorization({ defaults, override,
      at: action.publicationTransitionAt });
    const actionIncludesEmail = action.notificationChannels?.email !== false;
    if (!actionIncludesEmail || !publishedScheduleNotificationChannelIncludes(effectiveChannel, "email") ||
        Number(defaults?.publishedScheduleNotificationChannelRevision || 0) !==
          Number(action.notificationSettingsRevision?.channel || defaults?.publishedScheduleNotificationChannelRevision || 0)) {
      return { eligible: false, obsolete: true, reason: "Published schedule email is no longer selected for this team." };
    }
    if (!defaults || defaults.availabilityAutomationEnabled !== true ||
        defaults.automaticPublishedScheduleNotificationsEnabled !== true ||
        defaults.availabilityEmailDeliveryEnabled !== true ||
        defaults.automaticPublishedScheduleNotificationsActivatedAt !== action.notificationActivationBoundaryAt ||
        defaults.availabilityAutomationActivatedAt !== action.availabilityAutomationActivationBoundaryAt ||
        defaults.availabilityEmailDeliveryActivatedAt !== action.availabilityEmailActivationBoundaryAt) {
      return { eligible: false, obsolete: true, reason: "Published schedule email notifications or automatic email delivery are disabled." };
    }
    if ((override?.automaticPublishedScheduleNotificationsMode || "inherit") === "disabled") {
      return { eligible: false, obsolete: true, reason: "Published schedule email notifications are disabled for this team." };
    }
    if (!isValidPortableTimeZone(church.serviceTimeZone)) {
      return { eligible: false, reviewRequired: true, obsolete: true,
        reason: "Set a valid church time zone before sending this schedule." };
    }
    if (publishedScheduleAssignmentSnapshotHash(schedule, hashValue) !== action.assignmentSnapshotHash) {
      return { eligible: false, obsolete: true, reason: "Schedule assignments changed after publication. Use the manual schedule update workflow." };
    }
    return { eligible: true, church, defaults, team, override, schedule, savedAction, effectiveChannel,
      notificationAuthorization };
  };

  const readRecipients = async ({ churchId, team, schedule, church, now = () => new Date(), targetMemberId = "" }) => {
    const assignedSlotCount = Object.values(schedule.assignments || {}).reduce((total, cells) =>
      total + Object.keys(cells || {}).length, 0);
    if (assignedSlotCount > MAX_SLOTS) {
      return { reviewRequired: true, reason: `This schedule has ${assignedSlotCount} assignment slots; the safe limit is ${MAX_SLOTS}. Remove or split assignments before retrying.`, recipients: [] };
    }
    const assignedMemberIds = getScheduleAssignedMemberIds(schedule);
    const memberIds = targetMemberId ? [targetMemberId] : assignedMemberIds;
    if (memberIds.length > MAX_RECIPIENTS) {
      return { reviewRequired: true, reason: `This schedule has ${memberIds.length} recipients; the safe limit is ${MAX_RECIPIENTS}. Reduce the audience before retrying.`, recipients: [] };
    }
    const occurrenceById = new Map((schedule.occurrences || []).map((occurrence) => [occurrence.occurrenceId, occurrence]));
    const upcoming = [];
    const excludedReasonsByMember = new Map();
    for (const [occurrenceId, cells] of Object.entries(schedule.assignments || {})) {
      const occurrence = occurrenceById.get(occurrenceId);
      for (const [cellKey, cell] of Object.entries(cells || {})) {
        const memberId = scheduleSlotMemberId(cell);
        if (!memberId || (targetMemberId && memberId !== targetMemberId)) continue;
        const startsAt = Date.parse(occurrence?.startsAt || "");
        if (!Number.isFinite(startsAt)) {
          if (!excludedReasonsByMember.has(memberId)) excludedReasonsByMember.set(memberId, "service_time_unavailable");
          continue;
        }
        if (startsAt <= now().getTime()) {
          if (!excludedReasonsByMember.has(memberId)) excludedReasonsByMember.set(memberId, "no_upcoming_assignments");
          continue;
        }
        upcoming.push({ occurrenceId, cellKey, cell, memberId, occurrence });
      }
    }
    const positionIds = [...new Set(upcoming.map(({ cellKey }) => String(cellKey).split("::")[0]))];
    const [members, positions] = await Promise.all([
      mapWithConcurrency(memberIds, DISPATCH_CONCURRENCY, (memberId) => getDoc(COLLECTIONS.teamRosterMembers, memberId)),
      mapWithConcurrency(positionIds, DISPATCH_CONCURRENCY, (positionId) => getDoc(COLLECTIONS.teamPositions, positionId)),
    ]);
    const memberById = new Map(members.filter(Boolean).map((member) => [member.memberId, member]));
    const guestById = new Map((schedule.guests || []).filter((guest) => guest?.guestId).map((guest) => [guest.guestId, guest]));
    const positionById = new Map(positions.filter(Boolean).map((position) => [position.positionId, position]));
    const activeTeamMember = (member) => Array.isArray(team.memberIds) && team.memberIds.includes(member.memberId) &&
      (!member.teamMemberships?.[team.teamId] ||
        (member.teamMemberships[team.teamId].active !== false && member.teamMemberships[team.teamId].status !== "inactive"));
    const slotsByMember = new Map();
    for (const { occurrenceId, cellKey, memberId, occurrence } of upcoming) {
      const positionId = String(cellKey).split("::")[0];
      const position = positionById.get(positionId);
      if (!position || position.churchId !== churchId || position.teamId !== schedule.teamId) {
        if (!excludedReasonsByMember.has(memberId)) excludedReasonsByMember.set(memberId, "assignment_position_unavailable");
        continue;
      }
      const slots = slotsByMember.get(memberId) || [];
      const assignmentCreatedAt = String(schedule.primaryAssignmentCreatedAt?.[occurrenceId]?.[cellKey] || "");
      const assignmentGeneration = assignmentCreatedAt
        ? hashValue(JSON.stringify([memberId, assignmentCreatedAt])) : "";
      slots.push({ occurrenceId, cellKey, occurrence, position,
        ...(assignmentCreatedAt ? { assignmentCreatedAt, assignmentGeneration } : {}) });
      slotsByMember.set(memberId, slots);
    }
    const recipients = await mapWithConcurrency(memberIds, DISPATCH_CONCURRENCY, async (memberId) => {
      const member = memberById.get(memberId);
      const guest = guestById.get(memberId);
      const slots = slotsByMember.get(memberId) || [];
      const filteredAssignments = {};
      for (const slot of slots) {
        (filteredAssignments[slot.occurrenceId] ||= {})[slot.cellKey] = schedule.assignments?.[slot.occurrenceId]?.[slot.cellKey];
      }
      const assignments = getScheduleMemberAssignments({ schedule: { ...schedule, assignments: filteredAssignments }, memberId, positions });
      if (!slots.length) {
        return { memberId, member, guest, slots, assignments, eligible: false,
          reason: excludedReasonsByMember.get(memberId) || "no_upcoming_assignments" };
      }
      const matchingMember = member && member.churchId === churchId && !member.archivedAt &&
        (!member.status || !["inactive", "archived"].includes(member.status)) && activeTeamMember(member) && assignments.length;
      if (!matchingMember && guest && assignments.length && slots.length) {
        return { memberId, member, guest, slots, assignments, eligible: false, reason: "guest_assignment_unsupported" };
      }
      if ((!matchingMember && !guest) || !assignments.length || !slots.length) {
        return { memberId, member, guest, slots, assignments, eligible: false, reason: "assignment_not_current" };
      }
      let membership = null;
      let user = null;
      if (matchingMember && member.userId) {
        [membership, user] = await Promise.all([
          getMembershipForUser(member.userId, churchId),
          getUserByUid(member.userId),
        ]);
        if (!membership || membership.status !== "active" || !user || user.disabled === true || user.disabledAt || user.archivedAt) {
          return { memberId, member, guest, slots, assignments, membership, user,
            eligible: false, reason: "account_not_active" };
        }
        if (!isNotificationEnabled("scheduleAssignments",
          normalizeNotificationPreferences(membership.notifications).scheduleAssignments)) {
          return { memberId, member, guest, slots, assignments, membership, user,
            eligible: false, reason: "email_preference_disabled" };
        }
      }
      const addressSource = matchingMember ? member : { ...guest, memberId };
      const address = resolveMemberAddress(addressSource, () => ({ email: user?.primaryEmail || user?.email || "" }));
      const email = validEmail(normalizeEmail(address?.email || ""));
      if (!address?.reachable || !email) {
        return { memberId, member, guest, slots, assignments, membership, user,
          eligible: false, reason: "email_contact_unavailable" };
      }
      const firstName = clean(matchingMember ? member.firstName : guest.name).split(" ")[0] || "";
      return { memberId, member: matchingMember ? member : null, guest: matchingMember ? null : guest,
        slots, assignments, membership, user, firstName, email, eligible: true };
    });
    return { reviewRequired: false, recipients, church, memberIds, positions };
  };

  const manualDeliverySlots = async ({ churchId, scheduleId, email, memberId, slots }) => {
    const delivered = new Set();
    await mapWithConcurrency(slots, DISPATCH_CONCURRENCY, async (slot) => {
      const key = deliveryKey({ recipient: email, event: "schedule.assigned", subject: scheduleId,
        occurrence: `${slot.occurrenceId}#${slot.cellKey}${slot.assignmentGeneration ? `#${slot.assignmentGeneration}` : ""}` });
      const id = hashValue(`${churchId}|${key}`);
      const existing = await getDoc(COLLECTIONS.notificationDeliveries, id);
      if (isScheduleAssignmentCoverageAccepted(existing, memberId)) delivered.add(key);
    });
    return delivered;
  };

  const markUnclaimedReview = ({ db, action, ref, now, failureClassification, reviewReason }) =>
    db.runTransaction(async (transaction) => {
      const actionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId);
      const [actionSnapshot, intentSnapshot] = await Promise.all([transaction.get(actionRef), transaction.get(ref)]);
      if (!actionSnapshot.exists || actionSnapshot.data().state !== "claimed" ||
          actionSnapshot.data().claimToken !== action.claimToken ||
          Date.parse(actionSnapshot.data().claimExpiresAt || "") <= now().getTime() ||
          !intentSnapshot.exists || !["ready", "retryable_failure"].includes(intentSnapshot.data().status)) return false;
      transaction.set(ref, { status: "review_required", failureClassification, reviewReason,
        updatedAt: stamp(now) }, { merge: true });
      return true;
    });

  const makeMessage = async ({ recipient, context, intent, assignments, now }) => {
    const timeZone = context.church.serviceTimeZone;
    const formatWhen = (assignment) => {
      const date = new Date(assignment.startsAt || "");
      if (!Number.isNaN(date.getTime())) {
        return date.toLocaleString("en-US", { timeZone, weekday: "long", month: "short", day: "numeric",
          hour: "numeric", minute: "2-digit", timeZoneName: "short" });
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(assignment.serviceDate || "")) {
        const localDate = new Date(`${assignment.serviceDate}T12:00:00.000Z`);
        return `${localDate.toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" })} (time to be confirmed)`;
      }
      return "Date and time to be confirmed";
    };
    const responseExpiresAt = Date.parse(intent.createdAt || "") + 120 * 24 * 60 * 60 * 1000;
    if (!Number.isFinite(responseExpiresAt) || responseExpiresAt <= now().getTime()) return null;
    const memberId = recipient.memberId;
    const tokenPayload = { churchId: context.schedule.churchId, scheduleId: context.schedule.scheduleId, memberId };
    const rendered = await renderScheduleAssignmentEmail({
      churchName: clean(context.church.name) || "WorshipSync",
      memberFirstName: recipient.firstName || "",
      scheduleUrl: `${appBaseUrl}/#/my-schedule`,
      acceptUrl: buildAssignmentResponseUrl(tokenPayload, "accepted", responseExpiresAt),
      declineUrl: buildAssignmentResponseUrl(tokenPayload, "declined", responseExpiresAt),
      assignments: assignments.map((assignment) => ({
        serviceName: clean(assignment.serviceName) || "Service",
        when: formatWhen(assignment),
        positionName: assignment.positionName,
        teamName: clean(context.team.name),
      })),
    });
    return {
      subject: assignments.length === 1
        ? `You are scheduled for ${clean(assignments[0].serviceName) || "a service"}`
        : `You are scheduled for ${assignments.length} services`,
      ...rendered,
    };
  };

  const prepareIntent = async ({ db, action, context, recipient, now, runId, priorOperationIntents = [] }) => {
    const identity = identityFor({ churchId: action.churchId, scheduleId: action.scheduleId,
      memberId: recipient.memberId, email: recipient.email, slots: recipient.slots });
    const ref = db.collection(COLLECTIONS.notificationIntents).doc(identity.intentId);
    const existing = await ref.get();
    if (existing.exists) {
      const row = existing.data();
      if (row.churchId !== action.churchId || row.scheduleId !== action.scheduleId ||
          row.recipientId !== recipient.memberId || row.operationId !== action.actionId ||
          row.intentType !== "schedule_assignment_email_notification" || row.channel !== "email" ||
          row.idempotencyKey !== identity.idempotencyKey || row.providerIdempotencyKey !== identity.providerIdempotencyKey) {
        return { conflict: true };
      }
      if (["sent", "unknown", "review_required", "failed", "suppressed"].includes(row.status)) return { existing: row, ref };
      return { existing: row, ref };
    }
    const assignmentsHash = hashValue(JSON.stringify(stableValue({ assignments: recipient.assignments,
      generations: recipient.slots.map((slot) => [slot.occurrenceId, slot.cellKey, slot.assignmentGeneration || ""]) })));
    const slotsHash = hashValue(JSON.stringify(stableValue(recipient.slots.map((slot) =>
      [slot.occurrenceId, slot.cellKey, slot.assignmentGeneration || ""]))));
    const priorForRecipient = priorOperationIntents.find((doc) => {
      const row = doc.data();
      return row.churchId === action.churchId && row.scheduleId === action.scheduleId &&
        row.operationId === action.actionId && row.recipientId === recipient.memberId &&
        row.intentType === "schedule_assignment_email_notification" && row.channel === "email" &&
        row.assignmentSnapshotHash === assignmentsHash && row.assignedSlotSnapshotHash === slotsHash;
    });
    if (priorForRecipient) return { existing: priorForRecipient.data(), ref: priorForRecipient.ref };
    const assignmentCoverage = scheduleAssignmentCoverageRows({ churchId: action.churchId, scheduleId: action.scheduleId,
      recipientEmail: recipient.email, memberId: recipient.memberId, slots: recipient.slots,
      hashValue, collections: COLLECTIONS, db, schedule: context.schedule })
      .map(({ id, occurrenceId, cellKey, assignmentGeneration, assignmentCreatedAt, logicalOccurrenceId, positionId }) => ({
        id, occurrenceId, cellKey, ...(assignmentGeneration ? { assignmentGeneration, assignmentCreatedAt } : {}),
        ...(logicalOccurrenceId ? { logicalOccurrenceId } : {}), ...(positionId ? { positionId } : {}),
      }));
    const createdAt = stamp(now);
    await db.runTransaction(async (transaction) => {
      const actionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId);
      const [actionSnapshot, intentSnapshot] = await Promise.all([transaction.get(actionRef), transaction.get(ref)]);
      if (!actionSnapshot.exists || actionSnapshot.data().state !== "claimed" || actionSnapshot.data().claimToken !== action.claimToken || intentSnapshot.exists) return;
      transaction.create(ref, {
        ...identity,
        churchId: action.churchId,
        teamId: action.teamId,
        scheduleId: action.scheduleId,
        sourceType: "team_schedule",
        sourceId: action.scheduleId,
        sourceVersion: action.assignmentSnapshotHash,
        intentType: "schedule_assignment_email_notification",
        channel: "email",
        recipientId: recipient.memberId,
        memberId: recipient.memberId,
        recipientType: recipient.guest ? "guest" : "roster_member",
        recipientEmail: recipient.email || null,
        operationId: action.actionId,
        createdByRunId: runId || null,
        deliveryAuthorization: { kind: "automatic", activationBoundaryAt: action.notificationActivationBoundaryAt },
        assignmentSnapshotHash: assignmentsHash,
        assignedSlotSnapshotHash: slotsHash,
        assignmentCoverage,
        messageFingerprint: "",
        status: "ready",
        attemptCount: 0,
        createdByAutomation: true,
        ...(recipient.eligible ? {} : { preparationEligibility: recipient.reason || "not_eligible" }),
        createdAt,
        updatedAt: createdAt,
      });
    });
    const saved = await ref.get();
    return { existing: saved.exists ? saved.data() : null, ref, identity };
  };

  const coverageRowsForRecipient = ({ db, action, recipient, slots, schedule }) =>
    scheduleAssignmentCoverageRows({ churchId: action.churchId, scheduleId: action.scheduleId,
      recipientEmail: recipient.email, memberId: recipient.memberId, slots,
      hashValue, collections: COLLECTIONS, db, schedule });

  const reservationRowsForRecipient = ({ db, action, recipient, slots, schedule }) =>
    scheduleAssignmentReservationRows({ churchId: action.churchId, scheduleId: action.scheduleId,
      memberId: recipient.memberId, slots, hashValue, collections: COLLECTIONS, db, schedule });

  const finalizeAcceptedWithLedger = ({ db, ref, claimToken, recipient, coverageRows, now, providerMessageId,
    reservationArgs }) =>
    acceptScheduleAssignmentEmail({ db, ref, claimToken, recipientId: recipient.memberId, coverageRows,
      providerMessageId, timestamp: () => stamp(now),
      ...reservationArgs,
      buildConfirmationFollowUpWork: (args) => buildAcceptedAssignmentConfirmationFollowUpWork({
        ...args, collections: COLLECTIONS, hashValue,
      }) });

  const deliverOne = async ({ db, action, context, recipient, intentRow, runId, now }) => {
    const ref = intentRow.ref;
    const identity = identityFor({ churchId: action.churchId, scheduleId: action.scheduleId,
      memberId: recipient.memberId, email: recipient.email, slots: recipient.slots });
    const current = await readAuthorization({ db, action, claimToken: action.claimToken, now });
    if (!current.eligible) return { blocked: current.reason };
    const freshAudience = await readRecipients({ churchId: action.churchId, team: current.team,
      schedule: current.schedule, church: current.church, targetMemberId: recipient.memberId, now });
    const freshRecipient = freshAudience.recipients?.find((row) => row.memberId === recipient.memberId);
    if (!freshRecipient?.eligible) {
      await suppressUnclaimedSchedulingEmail({ db, ref, reason: freshRecipient?.reason || "recipient_no_longer_assigned",
        timestamp: () => stamp(now), actionRef: db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId),
        actionClaimToken: action.claimToken, now });
      return { suppressed: true };
    }
    if (intentRow.recipientEmail && freshRecipient.email !== intentRow.recipientEmail) {
      await markUnclaimedReview({ db, action, ref, now, failureClassification: "destination_changed",
        reviewReason: "The recipient address changed before delivery. Review the current contact before sending." });
      return { review: true };
    }
    const assignmentsHash = hashValue(JSON.stringify(stableValue({ assignments: freshRecipient.assignments,
      generations: freshRecipient.slots.map((slot) => [slot.occurrenceId, slot.cellKey, slot.assignmentGeneration || ""]) })));
    const slotsHash = hashValue(JSON.stringify(stableValue(freshRecipient.slots.map((slot) =>
      [slot.occurrenceId, slot.cellKey, slot.assignmentGeneration || ""]))));
    if (assignmentsHash !== intentRow.assignmentSnapshotHash || slotsHash !== intentRow.assignedSlotSnapshotHash) {
      await suppressUnclaimedSchedulingEmail({ db, ref, reason: "assignment_changed_before_delivery", timestamp: () => stamp(now),
        actionRef: db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId),
        actionClaimToken: action.claimToken, now });
      return { suppressed: true };
    }
    const manualSent = await manualDeliverySlots({ churchId: action.churchId, scheduleId: action.scheduleId,
      email: freshRecipient.email, memberId: freshRecipient.memberId, slots: freshRecipient.slots });
    const toSendSlots = freshRecipient.slots.filter((slot) => !manualSent.has(deliveryKey({ recipient: freshRecipient.email,
      event: "schedule.assigned", subject: action.scheduleId,
      occurrence: `${slot.occurrenceId}#${slot.cellKey}${slot.assignmentGeneration ? `#${slot.assignmentGeneration}` : ""}` })));
    if (!toSendSlots.length) {
      await suppressUnclaimedSchedulingEmail({ db, ref, reason: "already_sent_manually", timestamp: () => stamp(now),
        actionRef: db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId),
        actionClaimToken: action.claimToken, now });
      return { suppressed: true, manualSuppressed: freshRecipient.slots.length };
    }
    const claimToken = crypto.randomUUID();
    const coverageRows = coverageRowsForRecipient({ db, action, recipient: freshRecipient, slots: toSendSlots,
      schedule: current.schedule });
    const actionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId);
    const reservationRows = reservationRowsForRecipient({ db, action, recipient: freshRecipient,
      slots: toSendSlots, schedule: current.schedule });
    const reservationArgs = { reservationRows, reservationOwnerOperationId: action.actionId,
      reservationIntentId: action.actionId };
    const explicitlyAuthorizedBothChannels = action.notificationChannels?.email === true &&
      action.notificationChannels?.sms === true && current.effectiveChannel === "both" &&
      current.notificationAuthorization?.email === true && current.notificationAuthorization?.sms === true;
    const reservationClaimed = await claimScheduleAssignmentReservations({ db, rows: reservationRows,
      ownerOperationId: action.actionId, intentId: action.actionId, channel: "email",
      purpose: "schedule_assignment_email_notification", state: "preparing",
      timestamp: () => stamp(now), now, actionRefForId: (id) => db.collection(COLLECTIONS.teamSchedulingActions).doc(id),
      actionClaimToken: action.claimToken, requireActionClaim: true, releasePreparingOnConflict: true,
      explicitlyAuthorizedBothChannels });
    if (!reservationClaimed) return { blocked: true, reservationConflict: true };
    const claimed = await claimScheduleAssignmentEmail({ db, ref, actionRef, actionClaimToken: action.claimToken,
      coverageRows, recipientId: freshRecipient.memberId, claimToken, timestamp: () => stamp(now), now,
      leaseMs: SEND_LEASE_MS });
    if (claimed.terminal !== "claimed") {
      await updateScheduleAssignmentReservationState({ db, rows: reservationRows,
        ownerOperationId: action.actionId, intentId: action.actionId, state: "released",
        onlyFromStates: ["preparing"], actionRef, actionClaimToken: action.claimToken, now,
        timestamp: stamp(now) });
      return claimed;
    }
    const claimedSlotKeys = new Set(claimed.toSendRows.map((row) => `${row.occurrenceId}#${row.cellKey}`));
    const claimedSlots = toSendSlots.filter((slot) => claimedSlotKeys.has(`${slot.occurrenceId}#${slot.cellKey}`));
    const assignmentGroups = new Map();
    for (const slot of claimedSlots) {
      const group = assignmentGroups.get(slot.occurrenceId) || {
        occurrenceId: slot.occurrenceId,
        serviceName: clean(slot.occurrence.name) || "Service",
        serviceDate: String(slot.occurrence.serviceDate || ""),
        startsAt: String(slot.occurrence.startsAt || ""),
        positionNames: [],
      };
      group.positionNames.push(clean(slot.position.name || slot.position.label) || "Volunteer position");
      assignmentGroups.set(slot.occurrenceId, group);
    }
    const assignments = [...assignmentGroups.values()].map((row) => ({ ...row,
      positionName: [...new Set(row.positionNames)].sort().join(", "), }));
    const message = await makeMessage({ recipient: freshRecipient, context: current, intent: intentRow, assignments, now });
    if (!message) {
      await finishScheduleAssignmentEmail({ db, ref, coverageRows: claimed.toSendRows, claimToken,
        actionRef, actionClaimToken: action.claimToken, now, status: "review_required",
        failureClassification: "response_token_expired",
        reviewReason: "The response link expired before delivery.", timestamp: () => stamp(now), ...reservationArgs });
      return { review: true };
    }
    const fingerprint = hashValue(JSON.stringify([message.subject, message.text, message.html]));
    if (intentRow.messageFingerprint && intentRow.messageFingerprint !== fingerprint) {
      await finishScheduleAssignmentEmail({ db, ref, coverageRows: claimed.toSendRows, claimToken,
        actionRef, actionClaimToken: action.claimToken, now, status: "review_required",
        failureClassification: "message_changed",
        reviewReason: "The email content changed after it was prepared. Review the schedule before sending.",
        timestamp: () => stamp(now), ...reservationArgs });
      return { review: true };
    }
    const communicationContentSnapshot = createScheduleCommunicationContentSnapshot({
      recipientId: freshRecipient.memberId,
      channel: "email",
      purpose: "schedule_assignment_email_notification",
      templateVersion: "schedule-assignment-email-v1",
      messageFingerprint: fingerprint,
      assignments: claimedSlots.map((slot) => ({
        recipientId: freshRecipient.memberId,
        occurrenceId: slot.occurrenceId,
        logicalOccurrenceId: slot.occurrence.logicalOccurrenceId || slot.occurrenceId,
        serviceId: slot.occurrence.serviceId || "",
        serviceIds: slot.occurrence.serviceIds || [],
        groupId: slot.occurrence.groupId || "",
        serviceName: clean(slot.occurrence.name) || "Service",
        serviceDate: String(slot.occurrence.serviceDate || ""),
        startsAt: String(slot.occurrence.startsAt || ""),
        cancellationState: slot.occurrence.cancellationState || "active",
        cancellationId: slot.occurrence.cancellationId || "",
        assignmentGeneration: slot.assignmentGeneration || "",
        assignmentCreatedAt: slot.assignmentCreatedAt || "",
        cellKey: slot.cellKey,
        positionId: String(slot.cellKey || "").split("::")[0],
        positionName: clean(slot.position?.name || slot.position?.label) || "Volunteer position",
      })),
    });
    await db.runTransaction(async (transaction) => {
      const [actionSnapshot, intentSnapshot] = await Promise.all([transaction.get(actionRef), transaction.get(ref)]);
      if (!actionSnapshot.exists || actionSnapshot.data().state !== "claimed" || actionSnapshot.data().claimToken !== action.claimToken ||
          !intentSnapshot.exists || intentSnapshot.data().claimToken !== claimToken || intentSnapshot.data().status !== "sending") return;
      transaction.set(ref, { messageFingerprint: fingerprint,
        ...(communicationContentSnapshot ? { communicationContentSnapshot } : {}),
        createdByRunId: runId || null, updatedAt: stamp(now) }, { merge: true });
    });
    const preDispatch = await readAuthorization({ db, action, claimToken: action.claimToken, now });
    if (!preDispatch.eligible) {
      if (preDispatch.claimLost) return { blocked: true };
      const suppressed = await finishScheduleAssignmentEmail({ db, ref, coverageRows: claimed.toSendRows, claimToken,
        actionRef, actionClaimToken: action.claimToken, now, status: "suppressed",
        failureClassification: "authorization_changed_before_dispatch", reviewReason: preDispatch.reason,
        lastError: null, timestamp: () => stamp(now), ...reservationArgs });
      return suppressed ? { suppressed: true } : { blocked: true };
    }
    const beforeSendRecipient = await readRecipients({ churchId: action.churchId, team: preDispatch.team,
      schedule: preDispatch.schedule, church: preDispatch.church, targetMemberId: recipient.memberId, now });
    const latest = beforeSendRecipient.recipients?.find((row) => row.memberId === recipient.memberId);
    const latestAssignmentsHash = latest && hashValue(JSON.stringify(stableValue({ assignments: latest.assignments,
      generations: latest.slots.map((slot) => [slot.occurrenceId, slot.cellKey, slot.assignmentGeneration || ""]) })));
    if (!latest?.eligible || latest.email !== freshRecipient.email ||
        latestAssignmentsHash !== intentRow.assignmentSnapshotHash) {
      const suppressed = await finishScheduleAssignmentEmail({ db, ref, coverageRows: claimed.toSendRows, claimToken,
        actionRef, actionClaimToken: action.claimToken, now, status: "suppressed",
        failureClassification: "eligibility_changed_before_dispatch",
        reviewReason: latest?.reason || "recipient_or_assignment_changed", lastError: null,
        timestamp: () => stamp(now), ...reservationArgs });
      return suppressed ? { suppressed: true } : { blocked: true };
    }
    if (!await confirmScheduleAssignmentEmailDispatch({ db, ref, coverageRows: claimed.toSendRows,
      actionRef, actionClaimToken: action.claimToken, claimToken, ...reservationArgs,
      reservationChannel: "email", reservationPurpose: "schedule_assignment_email_notification",
      explicitlyAuthorizedBothChannels, now })) return { blocked: true };
    try {
      const providerResponse = await sendEmail({ to: latest.email, subject: message.subject, textBody: message.text,
        htmlBody: message.html, tags: { type: "schedule_assigned", source: "published_schedule_automation" },
        idempotencyKey: identity.providerIdempotencyKey, requireProviderAcceptance: true, timeoutMs: 25_000 });
      const providerMessageId = String(providerResponse?.id || "").trim();
      if (!providerMessageId) {
        await finishScheduleAssignmentEmail({ db, ref, coverageRows: claimed.toSendRows, claimToken, status: "unknown",
          failureClassification: "missing_provider_receipt",
          reviewReason: "The provider response did not include an acceptance receipt.",
          timestamp: () => stamp(now), ...reservationArgs });
        return { review: true };
      }
      const accepted = await finalizeAcceptedWithLedger({ db, ref, claimToken, recipient: latest,
        coverageRows: claimed.toSendRows, now, providerMessageId, reservationArgs });
      return accepted ? { accepted: true } : { review: true };
    } catch (error) {
      const statusCode = Number(error?.statusCode || error?.status || error?.response?.status || 0);
      if (statusCode === 429) {
        const retryAt = new Date(now().getTime() + 60_000).toISOString();
        const firstAttemptAt = intentRow.firstAttemptAt || stamp(now);
        const safeToRetryUntil = new Date(Date.parse(firstAttemptAt) + SAFE_RETRY_WINDOW_MS).toISOString();
        await finishScheduleAssignmentEmail({ db, ref, coverageRows: claimed.toSendRows, claimToken,
          status: "retryable_failure", nextAttemptAt: retryAt, safeToRetryUntil,
          failureClassification: "provider_rejected_retryable", lastError: "Email provider asked the sender to retry later.",
          timestamp: () => stamp(now), ...reservationArgs });
        return { retryAt };
      }
      const definiteRejection = statusCode >= 400 && statusCode < 500 && statusCode !== 409;
      await finishScheduleAssignmentEmail({ db, ref, coverageRows: claimed.toSendRows, claimToken,
        status: definiteRejection ? "failed" : "unknown",
        failureClassification: definiteRejection ? "provider_rejected" : "provider_outcome_uncertain",
        reviewReason: definiteRejection ? null : "The provider outcome could not be confirmed; automatic resend is held.",
        lastError: definiteRejection ? "The email provider rejected the request." : "Email outcome could not be confirmed.",
        timestamp: () => stamp(now), ...reservationArgs });
      return definiteRejection ? { failed: true } : { review: true };
    }
  };

  const deliverEmail = async ({ churchId, teamId, action, claimToken, mode, runId, now = () => new Date() }) => {
    const db = requireFirestore?.();
    const counts = { recipientCount: 0, emailEligibleCount: 0, acceptedCount: 0, suppressedCount: 0,
      noEmailContactCount: 0, preferenceSkippedCount: 0, failedCount: 0, pendingCount: 0,
      retryableFailureCount: 0, uncertainCount: 0, intentCount: 0, sendingCount: 0, manualSuppressedCount: 0 };
    if (!db) return { blocked: true, completed: false, reason: "Durable notification delivery is unavailable.", ...counts };
    if (mode === "reconcile") {
      const current = await readAuthorization({ db, action, claimToken, now });
      if (current.claimLost) return { blocked: true, completed: false, reason: current.reason, ...counts };
      return suppressOperationIntents({ db, action, claimToken, reason: action.cancelRequestedAt
        ? "schedule_unpublished" : "published_schedule_notification_obsolete", now });
    }
    const initial = await readAuthorization({ db, action, claimToken, now });
    if (!initial.eligible) {
      // A stale processor must not suppress intents owned by a replacement
      // claim. The current owner will revalidate and reconcile them safely.
      if (initial.claimLost) return { blocked: true, completed: false, reason: initial.reason, ...counts };
      if (initial.reviewRequired) return { reviewRequired: true, completed: false, reason: initial.reason, ...counts };
      const suppressed = await suppressOperationIntents({ db, action, claimToken, reason: initial.reason, now });
      return suppressed;
    }
    const providerReady = automaticEmailDeliveryEnabled &&
      (typeof emailDeliveryConfigured === "function" ? emailDeliveryConfigured() : emailDeliveryConfigured) &&
      typeof sendEmail === "function" && typeof renderScheduleAssignmentEmail === "function";
    const audience = await readRecipients({ churchId, team: initial.team, schedule: initial.schedule,
      church: initial.church, now });
    if (audience.reviewRequired) return { reviewRequired: true, completed: false, reason: audience.reason, ...counts };
    counts.recipientCount = audience.recipients.length;
    for (const recipient of audience.recipients) {
      if (recipient.eligible) counts.emailEligibleCount += 1;
      else if (recipient.reason === "email_contact_unavailable") counts.noEmailContactCount += 1;
      else if (recipient.reason === "email_preference_disabled" || recipient.reason === "account_not_active") counts.preferenceSkippedCount += 1;
      else counts.suppressedCount += 1;
    }
    const priorOperationIntents = await operationIntents(db, action);
    if (priorOperationIntents.length > MAX_INTENTS) return { reviewRequired: true, completed: false,
      reason: "The notification exceeded its safe intent limit. Reduce the schedule audience and ask an administrator to review it.", ...counts };
    const prepared = await mapWithConcurrency(audience.recipients, DISPATCH_CONCURRENCY, async (recipient) =>
      prepareIntent({ db, action: { ...action, claimToken }, context: initial, recipient, now, runId, priorOperationIntents }));
    if (prepared.some((row) => row.conflict)) {
      return { reviewRequired: true, completed: false, reason: "A notification intent identity is occupied by unrelated delivery data.", ...counts };
    }
    if (mode !== "live") {
      return { completed: false, preparedOnly: true, lifecycle: "published_schedule_notifications_prepared", ...counts };
    }
    if (!providerReady) {
      return { blocked: true, completed: false,
        reason: !automaticEmailDeliveryEnabled ? "The SCHEDULING_AUTOMATION_EMAIL_ENABLED server gate is off." :
          "Automatic email delivery is not configured on this server.", ...counts };
    }
    // The preview above counts audience exclusions. For live results, derive
    // skips from durable intents so each recipient is counted once.
    counts.suppressedCount = 0;
    const docs = await operationIntents(db, action);
    if (docs.length > MAX_INTENTS) return { reviewRequired: true, completed: false,
      reason: `This operation has more than ${MAX_INTENTS} durable email intents. Ask an administrator to review and reduce the schedule audience.`, ...counts };
    let remainingDispatches = MAX_DISPATCHES_PER_RUN;
    const retryTimes = [];
    let dispatchResults = [];
    const candidates = [];
    const currentByMember = new Map(audience.recipients.map((row) => [row.memberId, row]));
    const actionRef = db.collection(COLLECTIONS.teamSchedulingActions).doc(action.actionId);
    const eligibilityCountedSeparately = (reason) => [
      "email_contact_unavailable", "email_preference_disabled", "account_not_active",
    ].includes(reason);
    for (const doc of docs) {
      const row = doc.data();
      if (row.churchId !== churchId || row.teamId !== teamId || row.scheduleId !== action.scheduleId || row.operationId !== action.actionId) continue;
      const coverageRefs = (row.assignmentCoverage || []).map((slot) =>
        slot?.id ? db.collection(COLLECTIONS.notificationDeliveries).doc(slot.id) : null).filter(Boolean);
      const reservationRows = reservationRowsForRecipient({ db, action, recipient: { memberId: row.recipientId },
        slots: row.assignmentCoverage || [], schedule: initial.schedule });
      if (row.status === "sending") {
        const recovered = await recoverExpiredSchedulingEmailLease({ db, ref: doc.ref, actionRef,
          actionClaimToken: action.claimToken, coverageRefs, reservationRows,
          reservationOwnerOperationId: action.actionId, reservationIntentId: action.actionId,
          timestamp: () => stamp(now), now });
        if (recovered.stale) return { blocked: true, completed: false,
          reason: "The published schedule notification claim is no longer current.", ...counts };
        if (recovered.recovered) { counts.uncertainCount += 1; continue; }
        if (recovered.active) {
          counts.sendingCount += 1;
          counts.pendingCount += 1;
          retryTimes.push(recovered.leaseExpiresAt);
          continue;
        }
      }
      const current = currentByMember.get(row.recipientId);
      if (row.status === "sent") { counts.acceptedCount += 1; continue; }
      if (["unknown", "review_required"].includes(row.status)) { counts.uncertainCount += 1; continue; }
      if (row.status === "suppressed") {
        if (!eligibilityCountedSeparately(row.suppressionReason) || current?.eligible) counts.suppressedCount += 1;
        continue;
      }
      if (row.status === "failed") { counts.failedCount += 1; continue; }
      if (!current?.eligible) {
        const reason = current?.reason || "recipient_no_longer_assigned";
        if (await suppressUnclaimedSchedulingEmail({ db, ref: doc.ref, reason, timestamp: () => stamp(now),
          actionRef, actionClaimToken: action.claimToken, now }) &&
            !eligibilityCountedSeparately(reason)) counts.suppressedCount += 1;
        continue;
      }
      const currentAssignmentsHash = hashValue(JSON.stringify(stableValue({ assignments: current.assignments,
        generations: current.slots.map((slot) => [slot.occurrenceId, slot.cellKey, slot.assignmentGeneration || ""]) })));
      const currentSlotsHash = hashValue(JSON.stringify(stableValue(current.slots.map((slot) =>
        [slot.occurrenceId, slot.cellKey, slot.assignmentGeneration || ""]))));
      if (row.assignmentSnapshotHash !== currentAssignmentsHash || row.assignedSlotSnapshotHash !== currentSlotsHash) {
        await suppressUnclaimedSchedulingEmail({ db, ref: doc.ref, reason: "assignment_or_occurrence_changed",
          timestamp: () => stamp(now), actionRef, actionClaimToken: action.claimToken, now });
        continue;
      }
      if (["ready", "retryable_failure"].includes(row.status)) candidates.push({ ref: doc.ref, row, recipient: current });
    }
    const batch = candidates.slice(0, remainingDispatches);
    dispatchResults = await mapWithConcurrency(batch, DISPATCH_CONCURRENCY, (candidate) =>
      deliverOne({ db, action: { ...action, claimToken }, context: initial, recipient: candidate.recipient,
        intentRow: { ...candidate.row, ref: candidate.ref }, runId, now }));
    remainingDispatches -= batch.length;
    for (const result of dispatchResults) {
      if (result?.accepted) counts.acceptedCount += 1;
      else if (result?.retryAt) { counts.retryableFailureCount += 1; retryTimes.push(result.retryAt); }
      else if (result?.review || result?.terminal === "review") counts.uncertainCount += 1;
      else if (result?.suppressed) counts.suppressedCount += 1;
      else if (result?.terminal === "in_progress" || result?.blocked) counts.pendingCount += 1;
      else if (result?.failed) counts.failedCount += 1;
      else if (result?.terminal === "retry_later" && result.nextAttemptAt) retryTimes.push(result.nextAttemptAt);
    }
    for (const candidate of candidates.slice(MAX_DISPATCHES_PER_RUN)) {
      counts.pendingCount += 1;
      if (candidate.row.nextAttemptAt) retryTimes.push(candidate.row.nextAttemptAt);
    }
    const latest = await operationIntents(db, action);
    if (latest.length > MAX_INTENTS) return { reviewRequired: true, completed: false,
      reason: `This operation has more than ${MAX_INTENTS} durable email intents. Ask an administrator to review and reduce the schedule audience.`, ...counts };
    counts.intentCount = latest.filter((doc) => doc.data().churchId === churchId && doc.data().operationId === action.actionId).length;
    const stillPending = latest.some((doc) => {
      const row = doc.data();
      return row.churchId === churchId && row.operationId === action.actionId &&
        ["ready", "sending", "retryable_failure"].includes(row.status);
    });
    if (stillPending || counts.pendingCount || counts.retryableFailureCount) {
      return { completed: false, retryAt: retryTimes.sort()[0] || new Date(now().getTime() + 30_000).toISOString(),
        lifecycle: "published_schedule_notifications_pending", ...counts };
    }
    if (counts.uncertainCount || counts.failedCount) {
      return { reviewRequired: true, completed: false,
        reason: "At least one schedule notification needs review.", ...counts };
    }
    return { completed: true, lifecycle: "published_schedule_notifications_complete", ...counts };
  };

  const deliver = async (options = {}) => {
    const { action, churchId, teamId, claimToken, mode, runId, now = () => new Date(),
      smsRunContext = null } = options;
    const emailSelected = action?.notificationChannels?.email !== false;
    const smsSelected = action?.notificationChannels?.sms === true;
    let email = { completed: true, skipped: true, lifecycle: "published_schedule_email_not_selected" };
    if (emailSelected) {
      try {
        email = await deliverEmail({ churchId, teamId, action, claimToken, mode, runId, now });
      } catch {
        email = { blocked: true, completed: false, reason: "Published schedule email delivery could not complete." };
      }
    }
    // Channels advance independently: an email failure or review never blocks
    // the explicitly authorized initial SMS operation.
    let sms = { completed: true, skipped: true, lifecycle: "published_schedule_sms_not_selected" };
    if (smsSelected) {
      try {
        sms = await dispatchAutomaticScheduleSms({ churchId, teamId, scheduleId: action.scheduleId,
          action, claimToken, mode, runId, now, smsRunContext });
      } catch {
        sms = { blocked: true, completed: false, reason: "Published schedule SMS delivery could not complete." };
      }
    }
    return combinePublishedScheduleNotificationResults({ emailSelected, smsSelected, email, sms });
  };

  return { deliver, suppressOperationIntents };
};
